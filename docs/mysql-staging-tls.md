# Experimental MySQL staging connection with verified TLS
This candidate adds explicitly configured TLS for GhostRun read-only MySQL checks. It targets authorized staging only. Alpha.19's existing loopback fixture mode stays unchanged; no remote connection is permitted unless the profile explicitly selects verified TLS. Do not use production data or credentials.

## Configure an isolated staging profile
Copy [the example profile](../templates/mysql-staging.profile.json) to your isolated project's `.ghostrun/profiles/mysql-staging.json` and personalize only environment names and the intended staging URL. This is candidate source, not functionality already published in alpha.19.

Use the real DNS hostname on the database certificate, not its IP address or an arbitrary alias. Run the client inside an authorized network that can reach the staging database. Have the database administrator provision a separate reader with SELECT-only grants to only the intended staging tables or views, and enforce TLS (for MySQL, `REQUIRE SSL`). Do not grant write, admin or FILE privileges.

```json
{
  "name": "mysql-staging",
  "baseUrl": "https://staging.example.invalid",
  "auth": {"strategy": "none"},
  "services": {
    "mysql": {
      "connectionSecret": "GHOSTRUN_STAGING_MYSQL_URL",
      "tls": {
        "mode": "verify-identity",
        "caSecret": "GHOSTRUN_STAGING_MYSQL_CA"
      }
    }
  }
}
```

Set `GHOSTRUN_STAGING_MYSQL_URL` securely in the process/CI secret store, using format `mysql://reader:encoded-password@certificate-hostname:3306/database`. URL options are intentionally rejected. Use the administrator/provider's independently trusted PEM CA bundle, not a certificate retrieved from an unverified database endpoint. Set the CA env var to its content (not the path), for example `export GHOSTRUN_STAGING_MYSQL_CA="$(cat /trusted/staging-ca.pem)"` on Bash. Prefer the relevant regional CA bundle if the platform provides one. Never commit or echo the URL, password, private keys or raw query results. The CA is public trust material; its provenance still matters.

TLS 1.2 or 1.3, certificate-chain validation and DNS identity verification are mandatory. No insecure mode, untrusted-public-key retrieval, URL override, IP endpoint or downgrade to plaintext. GhostRun checks the negotiated session cipher/version before running the read-only query. Configuration diagnostics only validate inputs, not network reachability or certificate validity. The account must independently be limited to intended SELECT privileges.

## First synthetic check
Before connecting to application data, use an isolated staging fixture with no customer information. Run a known passing parameterized assertion, then an intentionally incorrect assertion (exit 1 and JUnit failure). Use bound parameters and a deterministic CI run without AI or automatic repair.

```json
{"id":"check","type":"action","action":"db:assert","databaseEngine":"mysql","sql":"SELECT COUNT(*) AS count FROM qa_fixture WHERE test_id = ?","params":["synthetic-001"],"assertType":"scalar","expected":"1"}
```

`ghostrun suite:run <suite> --profile mysql-staging --ci --no-ai --reporter junit --output result.xml`

Do not use this as an authorization firewall or expose the resulting variables and reports to unauthorized viewers. Query results may populate local variables; use synthetic fixtures or minimal non-sensitive columns. Do not interpolate DB results into report labels, browser scripts or external requests. TLS does not prove a host is staging; the operator must verify the endpoint belongs to the intended environment.

## Protocol proof
The synthetic CI creates a MySQL 8.4 server with a private fixture CA and DNS SAN using entirely disposable credentials, a second TLS-incapable server, and least-privilege readers. It verifies the actual CLI accepts the trusted host, rejects the same server at the wrong hostname, rejects an unrelated CA, rejects a non-TLS server, refuses missing CA and remote URLs without explicit TLS mode, and fails on wrong data or forbidden mutation. There is no actual company database access in this test.

See [MySQL encrypted connections](https://dev.mysql.com/doc/refman/8.4/en/using-encrypted-connections.html) and [mysql2 TLS configuration](https://sidorares.github.io/node-mysql2/docs/documentation/ssl).
