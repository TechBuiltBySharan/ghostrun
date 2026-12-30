# MySQL read-only fixture experiment

Alpha.19 includes experimental MySQL dialect support for GhostRun's existing database steps. It is not ready for authenticated remote application databases. The published alpha.19 accepts only literal loopback addresses (`127.0.0.1` or `[::1]`) are accepted in this first stage. The DB user **must** be independently provisioned with SELECT-only grants to the intended test fixture or tenant-scoped views. Do not use a privileged account or existing production data. The conservative SELECT grammar is not an access-control firewall; database authorization is still required.

In your isolated project profile:

```json
{
  "name":"mysql-fixture",
  "baseUrl":"http://127.0.0.1:1",
  "auth":{"strategy":"none"},
  "services":{"mysql":{"connectionSecret":"GHOSTRUN_MYSQL_TEST_URL"}}
}
```

Set the named environment variable to the local synthetic connection URL, not a URL in source control or a command log. Format: `mysql://user:password@127.0.0.1:3306/database`. Also set `GHOSTRUN_MYSQL_TEST_URL_SERVER_PUBLIC_KEY` to the trusted PEM RSA public key obtained directly from the disposable MySQL server, e.g. its `public_key.pem`. Never fetch an unverified key over the connection. The pinned authentication key is not transport encryption; this feature is strictly local and synthetic.

Example step (use raw `sql`, not `value`; bind all values as parameters):

```json
{"id":"check","type":"action","action":"db:assert","databaseEngine":"mysql","sql":"SELECT id FROM contacts WHERE tenant_id = ?","params":["alpha"],"assertType":"count","expected":"1"}
```

`db:query` can store JSON rows, count and first scalar in local execution variables for later synthetic assertions. Raw SQL is never interpolated; only parameters use existing variable substitution. MySQL errors are deliberately generic and do not include connection strings or returned data. Keep test labels and fixtures synthetic. Do not interpolate database result variables into report labels or other sensitive steps. If both engines are configured, explicitly select `databaseEngine` per step. Existing PostgreSQL default and `$1` binding remain unchanged. MySQL seeding, remote TLS and real application profiles are outside this experimental scope.

## Proof gate

CI provisions isolated MySQL 8.4 and PostgreSQL 17 services, generates two synthetic rows and independent SELECT-only reader accounts, then runs the built CLI with pass, fail, mutation refusal, and subsequent pass checks; Postgres direct driver parity and existing unit tests are included. The SQL validator tests reject unsafe syntax and unsupported functions, invalid URL and missing credentials; driver errors must be redacted. No customer data or live service credentials.

The separate [experimental staging TLS candidate](mysql-staging-tls.md) adds a strict remote identity gate; it is not included in npm alpha.19. Production readiness still requires independent staging validation and project-specific data/permission controls. This original mode remains purposely local and fixture-only.
