# Native SQLite compatibility candidate

Base: GhostRun 2.0.0-alpha.18, master
`8258343189909c2f1a523a34b55d9676cb53d5bc`.
This is an isolated dependency candidate, not a master merge or npm release.

## Why not Dependabot PR #25?

[PR #25](https://github.com/TechBuiltBySharan/ghostrun/pull/25) proposes
better-sqlite3 9.6.0 → 13.0.1 against an old base and is not directly mergeable.
The [upstream npm metadata and tarball](https://registry.npmjs.org/better-sqlite3/13.0.1)
and the PR lockfile require **Node >=22**. GhostRun currently declares
Node >=20, so accepting that major upgrade would silently break our existing
runtime contract. v13 bundles N-API native artifacts, but its tarball retains
binding.gyp and uses npm's implicit node-gyp configuration; a bundled prebuild
is not a guarantee no tool/header prerequisite remains. Inspected official
v13.0.1 Linux x64 ELF imports up to GLIBC_2.34 and GLIBCXX_3.4.29.

The candidate pins **12.11.1** exactly, the latest npm-published 12.x in the
registry when inspected. [Upstream package metadata](https://registry.npmjs.org/better-sqlite3/12.11.1)
declares Node20/22/24 among supported runtimes. The lockfile changes only the
SQLite dependency, no other runtime packages. Version 12.9.0 had actual Node20
prebuilds; [12.10.0 release](https://github.com/WiseLibs/better-sqlite3/releases/tag/v12.10.0)
removed EOL prebuilds. The latest compatible dependency is preferred over pinning
an older release merely to retain a prebuilt. Node20 remains supported by our
current contract, but this candidate requires its ordinary compiler fallback.
Do not remove Node20 support without an explicit version/support decision.

[Official 12.11.1 release assets](https://github.com/WiseLibs/better-sqlite3/releases/tag/v12.11.1)
provide Linux x64 ABI127 (Node22) and ABI137 (Node24), but no ABI115 (Node20).
Both verified upstream Linux x64 prebuilt binaries import no GLIBC version above
2.29 and no GLIBCXX version above 3.4.20. The actual clean consumer installation
must match the prebuild where available; inspecting a file is not by itself an
OS compatibility test. No native binary is added to GhostRun's tarball.

## Local verification

Official Node archives checked against their release SHA256 checksums:
20.20.2 (ABI115), 22.24.0 (ABI127), 24.24.0 (ABI137).
Host: Debian 13 Linux x64, glibc 2.41. Windows/macOS/ARM/musl/older Linux
not locally tested. Exact Node20 build prerequisites tested are the host's
Python3, make, and GCC/G++ with downloaded official matching Node headers.

- Source Node22 `npm ci`, typecheck/build, 121 unit tests and production
  `npm audit --omit=dev` (zero vulnerabilities) passed.
- Pack actual candidate tarball then independently `npm install --engine-strict
  --omit=dev` in a fresh consumer, not a source-tree-only import. On Node22 and
  Node24, the native addon SHA256 exactly matched the official ABI-specific
  prebuild; no SQLite C++ compilation occurred for those installs. They opened
  SQLite 3.53.2. Both actual installed CLI tests and consumer production audits
  passed with zero reported npm vulnerabilities.
- Node20.20.2 (ABI115) strict clean install succeeded after the normal
  prebuild-install fallback automatically fetched official checksummed Node
  headers and compiled SQLite/addon with the existing toolchain. No manual
  compiler flags or native asset injection. It took about eight minutes on
  this shared cloud host (not a performance benchmark). Actual CLI, database
  persistence and baseline migration tests passed with SQLite 3.53.2; the
  clean consumer production audit was also zero reported npm vulnerabilities.
- The consumer verifier creates an isolated project, imports two real API flows,
  creates pass/fail/empty suites, executes actual `suite:run --ci --no-ai
  --output json --reporter junit` through independent CLI processes, verifies
  deliberate fail and empty return nonzero, and repeats the passing suite.
  Requires exact fixture request counts, persisted project-local DB with
  two flows, three suites, three runs, schema version 8, integrity and foreign
  key consistency, run evidence plus JUnit verdicts. No external traffic.
- The deliberate status failure should persist passed+failed actions and no
  successful third action; this existing CLI does not always record the
  unexecuted node as a skipped step (not introduced by SQLite).
- A real disposable alpha.18 v9.6.0 project generated with the baseline CLI is
  reopened by the v12 candidate and its suite rerun without re-importing.
  Schema version, schema SQL, flow/suite IDs and substantive fields, suite
  membership, old run/step/API-response rows and old run artifact hashes are
  preserved on all three tested runtimes. Existing startup disk synchronization always updates flow
  `updated_at`; verifier records that timestamp difference rather than treating
  it as data loss. There are no changes to the database migration source.

## Reproduce and cross-platform gate

Build the source and pack an actual tarball once. In a new consumer directory:

```bash
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install --engine-strict --omit=dev /absolute/candidate.tgz
node /absolute/source/scripts/verify-sqlite-consumer.mjs \
  --cli "$PWD/node_modules/ghostrun-cli/ghostrun.js" \
  --evidence /absolute/new-evidence
```

For an actual old project migration test, append `--baseline /absolute/v9/ghostrun.js
--baseline-node /absolute/node20/bin/node` using trusted baseline dependencies.
All tests use fresh disposable directories and do not delete existing data,
credentials, or browser profiles. No AI/provider/browser usage in this verifier.

The separate native consumer workflow builds one tarball and tests fresh
installs on Linux, Windows and macOS across exact Node20/22/24 with strict
engines, audit, native runtime and actual CLI verification. Its results must be
reviewed before claiming cross-platform compatibility. Existing production and
release workflows are untouched.

## Known limitations

Node20 is EOL upstream and the candidate's Node20 build needs local toolchain
prerequisites (no upstream ABI115 prebuilt). The dependency still uses deprecated
prebuild-install, which is why v13's N-API path deserves a future explicit
Node22+ evaluation. Actual Node22/24 prebuilt resolution is verified locally,
not guaranteed where release downloads are blocked. Node24 npm emits install
script/deprecation warnings for native packages; do not bypass user script
approval policy. This audit reflects npm advisory data and is not a guarantee of no SQLite
native or embedded-library vulnerabilities. The [official SQLite CVE table](https://sqlite.org/cves.html)
lists fixes introduced in SQLite 3.54.0 (October 2026) after this candidate's
3.53.2. They generally depend on attacker-controlled SQL or malformed
database/WAL inputs. GhostRun's internal project database uses
application-controlled SQL and this candidate tests trusted disposable
project data; do not treat arbitrary imported SQLite files as trusted.
This pin is a compatibility-stage improvement over existing SQLite 3.45.3,
not the final native security posture. [Upstream v13.2.0](https://github.com/WiseLibs/better-sqlite3/releases/tag/v13.2.0)
contains SQLite 3.54.1 per upstream release history and has `gypfile:false`
with bundled native binaries, while still requiring Node >=22. Evaluate it
separately and request explicit approval before changing the Node20
support contract. A security review and current native advisory review remain
release gates. No real customer
database, historic arbitrary schema, Node20 alternate architecture, or
production deploy tested. Publishing remains a separate approval.
