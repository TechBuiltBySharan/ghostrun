# MySQL read-only checks

GhostRun alpha.19 supports an experimental local synthetic fixture. The alpha.20 candidate adds explicitly authorized, verified TLS connections to **remote staging only**; production databases are not supported. The SELECT validator is deliberately conservative and is not an authorization boundary. Independently provision a database account with SELECT-only or USAGE grants restricted to the intended staging tables or views. No writes, administration, FILE privileges, roles, grant option, or production data.

## Existing local fixture mode (unchanged)

The literal loopback endpoints 127.0.0.1 and [::1] retain their alpha.19 behavior. Example isolated profile:

~~~json
{
  "name": "mysql-fixture",
  "baseUrl": "http://127.0.0.1:1",
  "auth": {"strategy":"none"},
  "services": {"mysql":{"connectionSecret":"GHOSTRUN_MYSQL_TEST_URL"}}
}
~~~

Set the named environment secret to a disposable fixture URL: mysql://reader:encoded-password@127.0.0.1:3306/database. Set GHOSTRUN_MYSQL_TEST_URL_SERVER_PUBLIC_KEY to the independently trusted server RSA public key obtained directly from the disposable MySQL server. Never fetch an unverified key over the connection. This mode is not TLS and is limited to the original literal loopback fixture.

## Remote staging RDS example

Copy [the candidate profile template](../templates/mysql-staging.profile.json) to .ghostrun/profiles/mysql-staging.json. The project's own .ghostrun/config.json must explicitly opt in:

~~~json
{"policies":{"allowRemoteMysql":true}}
~~~

Merge that key into your existing configuration rather than replacing unrelated settings. A global config cannot grant remote MySQL access.

~~~json
{
  "name": "mysql-staging",
  "baseUrl": "https://staging.example.invalid",
  "auth": {"strategy":"none"},
  "services": {
    "mysql": {
      "connectionSecret": "GHOSTRUN_STAGING_MYSQL_URL",
      "allowedHosts": ["staging-db.example.rds.amazonaws.com"],
      "tlsCa": "amazon-rds",
      "maxExecutionTimeMs": 5000
    }
  }
}
~~~

Use the staging database's actual DNS endpoint as shown on its certificate; replace the example hostname in both the allowlist and secret URL with that exact hostname. Wildcard allowlists are refused. Literal non-loopback IP endpoints are refused even if listed in this candidate: mysql2's IP peer identity path has not been proven safe before authentication, so use a certificate DNS name. Do not substitute an alias absent from the certificate.

Set GHOSTRUN_STAGING_MYSQL_URL in the process/CI secret store, not in source, chat, or logs: mysql://reader:encoded-password@certificate-hostname:3306/database. URL options are intentionally rejected. tlsCa is optional: omit for Node's configured default trust store (system CAs where the runtime is configured to use them), set "amazon-rds" to use the pinned aws-ssl-profiles CA bundle, or give an absolute path or project-relative PEM CA file. Choose CA material from the administrator/provider, never retrieve it from an unverified remote DB. Set the server-side staging account REQUIRE SSL. Do not grant privileges besides SELECT/USAGE or use roles.

GhostRun requires TLS 1.2 or 1.3, chain and hostname validation, and checks the actual session cipher/version before querying. It checks SHOW GRANTS FOR CURRENT_USER() and fails with MYSQL_NOT_READ_ONLY for non-read-only or unrecognized grants, without logging grant text. It sets session transaction read-only, bounded max_execution_time (default 5000 ms, range 1–60000), and sql_select_limit 1000. No insecure TLS flags or plaintext fallback. Doctor shows whether the host is allowlisted, CA source, negotiated TLS, and whether grants passed; never URL, credentials, or grants. Run on a network authorized for the staging instance.

## First synthetic assertion

~~~json
{"id":"check","type":"action","action":"db:assert","databaseEngine":"mysql","sql":"SELECT COUNT(*) AS count FROM qa_fixture WHERE test_id = ?","params":["synthetic-001"],"assertType":"scalar","expected":"1"}
~~~

Run in a disposable staging workspace with synthetic test data:

~~~bash
ghostrun services doctor --profile mysql-staging
ghostrun suite:run my-staging-suite --profile mysql-staging --ci --no-ai --reporter junit --output result.xml
~~~

Expected codes: pass 0; incorrect assertion 1; remote configuration error (missing opt-in, allowlist, invalid CA-file) 2. TLS negotiation, wrong certificate or insufficient read-only grants fail the test; never retry with weaker transport. Test both a known passing assertion and intentionally incorrect data assertion. Keep test names and outputs synthetic.

db:query can set local JSON rows, count and first-scalar variables; use only minimum non-sensitive fixture data. Never interpolate raw SQL, DB result variables into logs, report labels, scripts, or outbound requests. Use bound params. PostgreSQL keeps its existing default and $1 bindings. If both engines configured choose databaseEngine explicitly.

## Verification

The disposable MySQL 8.4 CI fixtures use their own CA and DNS SAN; verify correct hostname, wrong hostname, wrong CA, no TLS, missing policy/allowlist, SELECT-only reader, rejection of INSERT/UPDATE grants, denied write by validator and read-only transaction, deliberate failed assertion and unchanged fixture rows. Existing local MySQL and PostgreSQL tests remain separate. No actual company database is accessed.

References: [MySQL encrypted connections](https://dev.mysql.com/doc/refman/8.4/en/using-encrypted-connections.html) and [mysql2 TLS configuration](https://sidorares.github.io/node-mysql2/docs/documentation/ssl).
