#!/usr/bin/env bash
# GitHub-hosted disposable synthetic databases only.
set -euo pipefail
CERTDIR="$(mktemp -d "$RUNNER_TEMP/mysql-certs.XXXXXX")"
mkdir "$CERTDIR/server"
chmod 755 "$CERTDIR/server"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj '/CN=GhostRun synthetic fixture CA' \
  -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign' \
  -keyout "$CERTDIR/ca-key.pem" -out "$CERTDIR/server/ca.pem"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj '/CN=Untrusted synthetic fixture CA' \
  -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign' \
  -keyout "$CERTDIR/wrong-ca-key.pem" -out "$CERTDIR/wrong-ca.pem"
openssl req -newkey rsa:2048 -nodes -subj '/CN=mysql-staging.fixture.test' \
  -keyout "$CERTDIR/server/server-key.pem" -out "$CERTDIR/server.csr"
printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:mysql-staging.fixture.test\n' > "$CERTDIR/server.ext"
openssl x509 -req -in "$CERTDIR/server.csr" -CA "$CERTDIR/server/ca.pem" -CAkey "$CERTDIR/ca-key.pem" \
  -CAcreateserial -days 2 -extfile "$CERTDIR/server.ext" -out "$CERTDIR/server/server-cert.pem"
# Public CA/cert may be read by the disposable server; private key only by its MySQL user.
uid="$(docker run --rm --entrypoint id mysql:8.4 -u mysql)"
sudo chown "$uid" "$CERTDIR/server/server-key.pem"
sudo chmod 600 "$CERTDIR/server/server-key.pem"
chmod 644 "$CERTDIR/server/ca.pem" "$CERTDIR/server/server-cert.pem"
tls_id="$(docker run -d --name ghostrun-mysql-verified-tls -p 127.0.0.1::3306 \
  -v "$CERTDIR/server:/fixture:ro" -e MYSQL_ROOT_PASSWORD=fixture-root-only -e MYSQL_DATABASE=ghostrun_fixture \
  mysql:8.4 --ssl-ca=/fixture/ca.pem --ssl-cert=/fixture/server-cert.pem --ssl-key=/fixture/server-key.pem --require-secure-transport=ON --general-log=ON --log-output=TABLE)"
plain_id="$(docker run -d --name ghostrun-mysql-no-tls -p 127.0.0.1::3306 \
  -e MYSQL_ROOT_PASSWORD=fixture-root-only -e MYSQL_DATABASE=ghostrun_fixture mysql:8.4 --tls-version=)"
for id in "$tls_id" "$plain_id"; do
  ready=0
  for i in $(seq 1 60); do
    if docker exec "$id" mysql --protocol=socket -uroot -pfixture-root-only -Nse 'SELECT 1 FROM information_schema.schemata WHERE schema_name="ghostrun_fixture"' 2>/dev/null | grep -qx 1; then
      # Final server accepts TCP, unlike the temporary initialization process.
      if docker exec "$id" mysqladmin --protocol=tcp -h127.0.0.1 --silent ping 2>/dev/null; then ready=1; break; fi
    fi
    sleep 2
  done
  if [ "$ready" -ne 1 ]; then docker logs "$id"; exit 1; fi
done
docker exec -i "$tls_id" mysql -uroot -pfixture-root-only ghostrun_fixture <<'SQL'
SELECT VERSION();
CREATE TABLE contacts (id VARCHAR(40) PRIMARY KEY, tenant_id VARCHAR(40) NOT NULL);
INSERT INTO contacts VALUES ('mine','alpha'),('other','beta');
CREATE USER 'ghostrun_reader'@'%' IDENTIFIED BY 'fixture-reader-only' REQUIRE SSL;
GRANT SELECT ON ghostrun_fixture.contacts TO 'ghostrun_reader'@'%';
CREATE USER 'ghostrun_writer'@'%' IDENTIFIED BY 'fixture-reader-only' REQUIRE SSL;
GRANT SELECT, INSERT ON ghostrun_fixture.contacts TO 'ghostrun_writer'@'%';
CREATE USER 'ghostrun_updater'@'%' IDENTIFIED BY 'fixture-reader-only' REQUIRE SSL;
GRANT SELECT, UPDATE ON ghostrun_fixture.contacts TO 'ghostrun_updater'@'%';
SQL
docker exec -i "$plain_id" mysql -uroot -pfixture-root-only ghostrun_fixture <<'SQL'
SELECT VERSION();
CREATE TABLE contacts (id VARCHAR(40) PRIMARY KEY, tenant_id VARCHAR(40) NOT NULL);
INSERT INTO contacts VALUES ('mine','alpha'),('other','beta');
CREATE USER 'ghostrun_reader'@'%' IDENTIFIED BY 'fixture-reader-only';
GRANT SELECT ON ghostrun_fixture.contacts TO 'ghostrun_reader'@'%';
SQL
printf '127.0.0.1 mysql-staging.fixture.test wrong-staging.fixture.test mysql-plaintext.fixture.test\n' | sudo tee -a /etc/hosts > /dev/null
tls_port="$(docker port "$tls_id" 3306/tcp | awk -F: '{print $NF}')"
plain_port="$(docker port "$plain_id" 3306/tcp | awk -F: '{print $NF}')"
{
  echo "GHOSTRUN_TLS_CONTAINER=ghostrun-mysql-verified-tls"
  echo "GHOSTRUN_TLS_MYSQL_URL=mysql://ghostrun_reader:fixture-reader-only@mysql-staging.fixture.test:$tls_port/ghostrun_fixture"
  echo "GHOSTRUN_TLS_WRONG_HOST_URL=mysql://ghostrun_reader:fixture-reader-only@wrong-staging.fixture.test:$tls_port/ghostrun_fixture"
  echo "GHOSTRUN_TLS_PLAINTEXT_URL=mysql://ghostrun_reader:fixture-reader-only@mysql-plaintext.fixture.test:$plain_port/ghostrun_fixture"
  echo "GHOSTRUN_TLS_MYSQL_CA_PATH=$CERTDIR/server/ca.pem"
  echo "GHOSTRUN_TLS_WRONG_CA_PATH=$CERTDIR/wrong-ca.pem"
} >> "$GITHUB_ENV"

{
  echo "GHOSTRUN_MYSQL_TEST_URL=mysql://ghostrun_reader:fixture-reader-only@127.0.0.1:$plain_port/ghostrun_fixture"
  echo "GHOSTRUN_MYSQL_TEST_URL_SERVER_PUBLIC_KEY<<GHOSTRUN_FIXTURE_PUBLIC_KEY"
  # MySQL may omit a final newline; the GitHub env delimiter must be on its own line.
  printf '%s\n' "$(docker exec "$plain_id" cat /var/lib/mysql/public_key.pem)"
  echo GHOSTRUN_FIXTURE_PUBLIC_KEY
} >> "$GITHUB_ENV"
