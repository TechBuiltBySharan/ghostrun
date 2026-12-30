# Native runtime requirements for the next 2.0 prerelease

This source change prepares alpha.19; the already-published alpha.18 and
stable 1.3.0 are unchanged. The next prerelease raises the runtime minimum
to **Node.js 22.14.0 and Node-API version 10**. Prefer the **current patched
Node 22 or 24 LTS** for real projects and CI. The exact minimum is a
compatibility test, not a security-patched runtime recommendation. Node 20
is no longer supported by the next alpha; stay on the prior release if you
cannot upgrade. Unsupported odd-numbered/EOL release lines are not tested.

GhostRun pins `better-sqlite3` to **13.2.0**, bundling SQLite 3.54.1 via the
upstream N-API native artifacts. This removes the old version-specific
SQLite download/build requirement on compatible platforms, not all native
installation requirements. Existing keytar still runs its native installer;
it may need system keychain libraries and a local build toolchain. A source
checkout npm install may also invoke node-gyp configuration. Don't suppress
lifecycle scripts to force an install. On Linux x64 the bundled native
SQLite binary requires glibc 2.34 and GLIBCXX 3.4.29; Alpine/musl, older
Linux distributions, other architectures and package-manager policies
need their own verification. Supported modern Windows/macOS/Linux CI
targets are gated by clean tarball installations and actual CLI tests.

To verify a staging project:

```bash
node --version
node -p 'process.versions.napi'
npm install --engine-strict --save-dev --save-exact ghostrun-cli@<approved-prerelease>
npx --no-install ghostrun doctor
npx --no-install playwright install chromium    # for browser runs
```

Replace the placeholder with the exact approved prerelease; do not install
this unreleased source as if it were already published. The
`Native SQLite consumer compatibility` CI workflow packs source once,
strict-installs that tarball in fresh consumers on Ubuntu 22.04, Windows
and macOS for Node22.14.0, current22 and current24, then opens SQLite and
runs pass/fail/empty/repeat API suites, validates JUnit and persistence,
and requires zero reported production npm audit advisories. It also
expects Node20 strict installation to fail before lifecycle scripts.
Local migration verification reopens an existing v9.6.0 GhostRun workspace
and checks old data and artifact hashes, without a destructive migration.

The [Node-API version matrix](https://nodejs.org/api/n-api.html#node-api-version-matrix)
documents the 22.14.0 boundary. [The upstream npm metadata](https://registry.npmjs.org/better-sqlite3/13.2.0)
contains the shipped release. SQLite 3.54.1 includes the October 2026
3.54.0 security fixes documented in [SQLite CVEs](https://sqlite.org/cves.html),
but newer core versions exist. A clean npm audit is not proof that bundled
SQLite has no native vulnerabilities. Treat local database files as trusted,
and do not open arbitrary attacker-controlled databases or execute arbitrary
SQL from untrusted sources. API/provider credentials are unnecessary for
this smoke test, and no production services are contacted.
