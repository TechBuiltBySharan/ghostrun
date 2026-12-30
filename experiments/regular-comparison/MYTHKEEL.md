# Mythkeel: choose your QA runner and browser

Mythkeel connects GhostRun (runner), Wisphelm (native browser controller) and the wider
BuiltBySharan QA universe. This helper currently covers **only the experimental
local Linux x86-64 browser comparison**, not Atlas or an installer for production QA.

- Regular GhostRun + Playwright is the default and the safest general starting point.
- Regular + Wisphelm is an optional native browser controller with the existing regular runner.
- Blood + Playwright uses the native GhostRun runner and the pinned Node adapter.
- Blood + Wisphelm is native end-to-end and needs no Node at runtime for this fixture.

This is an **open-source research experiment**, not an npm release, a general-purpose
browser, or a replacement for Playwright. Use the regular released GhostRun CLI for
its supported everyday workflows; do not use this experimental comparison on real
sites, credentials, production data or untrusted pages.

## 1. Prepare exact source builds once

Use a new working directory on a trusted Linux x86-64 computer (Ubuntu 22.04 CI
was verified), Python 3.9+, Git, and Node.js 22 for Regular or Playwright.
For native builds, use Blood 0.0.26 and Clang 19 (the tested CI toolchain).
Install required OS libraries with your normal package manager. Do not disable
Chromium sandboxing or weaken host policy if Chromium cannot start.

The helper never installs anything, downloads a browser, updates dependencies,
changes host settings or writes to an existing project. The commands below
are explicit user-run preparation, in fresh directories.

Use distinct clones of the same repository:

```bash
git clone --branch experiment/ghostrun-driver-comparison https://github.com/TechBuiltBySharan/ghostrun.git regular
git clone --branch experiment/ghostrun-blood https://github.com/TechBuiltBySharan/ghostrun.git blood
git clone --branch experiment/wisphelm-blood https://github.com/TechBuiltBySharan/ghostrun.git wisphelm
```

Verified regular adapter source is [1888ac28d87a58bd23466c8a0eeb46801a0146c5](https://github.com/TechBuiltBySharan/ghostrun/tree/1888ac28d87a58bd23466c8a0eeb46801a0146c5)
(base GhostRun 2.0.0-alpha.18); verified Blood 0.0.11 is
[4a272ac0f6198600ac483a87fa486c7caf8c9329](https://github.com/TechBuiltBySharan/ghostrun/tree/4a272ac0f6198600ac483a87fa486c7caf8c9329);
verified Wisphelm 0.0.4 is
[1e2e88eb08fab282e7a67a47487fe7d18f6fdbc9](https://github.com/TechBuiltBySharan/ghostrun/tree/1e2e88eb08fab282e7a67a47487fe7d18f6fdbc9).
Keep the helper from the experiment branch containing this file; use the verified
source revisions for the actual runner/controller builds. Version checks cannot
authenticate binaries. Build them from the trusted pinned source yourself.

### Pin Chromium and compiler

Official Linux x86-64 Chrome for Testing **headless shell 159.0.8154.112**:
[archive](https://storage.googleapis.com/chrome-for-testing-public/159.0.8154.112/linux64/chrome-headless-shell-linux64.zip).
Expected SHA-256:

```text
698e182d4e1144476a76e1453057a7cd8b4a5532270ff8813942df620b02a802
```

Official Blood **0.0.26** Linux x86-64:
[archive](https://github.com/anomalyco/blood/releases/download/v0.0.26/blood-0.0.26-linux-x86_64.tar.gz).
Expected SHA-256:

```text
48d8559540831112ae35d5699db990eec5176566eee8e3ac29505fd34e62c1e6
```

Use fresh download/extraction destinations and verify each archive (for example,
`sha256sum chrome-headless-shell-linux64.zip` and
`sha256sum blood-0.0.26-linux-x86_64.tar.gz`) against the values above **before**
extracting. Keep Blood compiler and its included standard library together.
Follow the pinned experiment [CI](../../.github/workflows/driver-comparison-experiment.yml)
for the signed LLVM repository setup, and use your supported package manager to
install Clang 19 as appropriate; the helper does not install LLVM or system libraries.

### Build only what your choice needs

Regular GhostRun (source-built; the published package does not contain these flags):

```bash
(cd regular && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci &&
 npm run typecheck && npm run build:bin)
```

Blood GhostRun 0.0.11 from pinned source:

```bash
(cd blood && git checkout --detach 4a272ac0f6198600ac483a87fa486c7caf8c9329 &&
 cd experiments/ghostrun-blood && blood pkg fetch && blood check &&
 blood test && blood lint && blood build -o ghostrun_blood)
```

Blood + Playwright needs its pinned adapter dependencies separately:

```bash
(cd blood/experiments/ghostrun-blood/browser &&
 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci)
```

Wisphelm 0.0.4 from pinned source:

```bash
(cd wisphelm && git checkout --detach 1e2e88eb08fab282e7a67a47487fe7d18f6fdbc9 &&
 cd experiments/wisphelm-blood && blood pkg fetch && blood check &&
 blood test && blood lint && blood build -o wisphelm_blood)
```

No Wisphelm build is needed for Playwright choices; no Blood compiler is needed
for Regular + Playwright. The Regular build includes its lockfile-pinned Playwright
1.61.1 dependency even when selecting Wisphelm. Blood + Wisphelm uses neither Node
nor the adapter at runtime. The explicit source-build commands may fetch trusted
pinned dependencies; there is no automatic package update or fallback.

## 2. Pick and run

Interactive (prompts for runner, driver and tool paths; defaults Regular/Playwright):

```bash
python3 regular/experiments/regular-comparison/mythkeel.py choose
```

For scripts/CI, use `demo` and flags. From the parent directory of the three clones,
set canonical absolute paths, adjusting the Chrome extraction path to your own:

```bash
HELPER="$PWD/regular/experiments/regular-comparison/mythkeel.py"
NODE="$(realpath "$(command -v node)")"
REGULAR="$PWD/regular/ghostrun.js"
BLOOD="$PWD/blood/experiments/ghostrun-blood/ghostrun_blood"
BRIDGE="$PWD/blood/experiments/ghostrun-blood/browser/bridge.mjs"
WISP="$PWD/wisphelm/experiments/wisphelm-blood/wisphelm_blood"
CHROME="/absolute/path/chrome-headless-shell-linux64/chrome-headless-shell"

python3 "$HELPER" demo --runner regular --driver playwright \
 --node "$NODE" --regular-cli "$REGULAR" --chrome "$CHROME"

python3 "$HELPER" demo --runner regular --driver wisphelm \
 --node "$NODE" --regular-cli "$REGULAR" --wisphelm "$WISP" --chrome "$CHROME"

python3 "$HELPER" demo --runner blood --driver playwright \
 --blood-cli "$BLOOD" --node "$NODE" --bridge "$BRIDGE" --chrome "$CHROME"

python3 "$HELPER" demo --runner blood --driver wisphelm \
 --blood-cli "$BLOOD" --wisphelm "$WISP" --chrome "$CHROME"
```

Replace `demo` with `doctor` to check the selected tool versions/path choices
without starting Chromium or issuing fixture HTTP requests. Doctor is a preflight,
not proof that a browser launches or that the tools are authentic. A missing or
incorrect tool causes a nonzero exit, never a silent driver fallback. The helper
does not support selecting by arbitrary executable names or untrusted paths.
Use `realpath` to get canonical paths.

The built-in demo starts an ephemeral trusted loopback HTTP fixture. It runs an
actual named mixed suite: GET/status/typed JSON → 24 browser actions (invalid
email, delayed access field, quantity, price, review, delayed confirmation,
one receipt, title/URL/element) → another independent GET/status/typed JSON.
All 30 actions must pass, with persisted evidence and correct HTTP order.
Add `--case wrong` to intentionally fail the price assertion at browser step 15;
the subsequent browser steps must skip, final API still pass, and exit is **1**.

Every invocation creates a new mode-0700 `/tmp/mythkeel-*` directory and fresh
project; no existing project is opened, overwritten or deleted. The output JSON
contains verdict, per-flow step statuses, exact JUnit path, raw JSON and evidence
directory. `summary.json` and `command.json` are retained beside the project.
Exit 0 = complete expected passing demo (or successful doctor); 1 = failed demo
including intentional failure; 2 = rejected inputs/setup/report inconsistency.
The fixture is stopped on exit. Normal browser ownership cleanup was verified by
the actual experiment; abrupt external termination is not a proven cleanup
guarantee. No existing profiles or credentials are used. Retained disposable
profiles/logs can consume disk during repeated demos.

## 3. What the measured evidence says

Historical single-suite medians for same trusted fixture and sandboxed Chrome:

| Combination | Simple 13 actions, v0.0.3* | Complex 30 actions, v0.0.4** |
|---|---:|---:|
| Regular / Playwright | 1,976.5 ms | 5,799.4 ms |
| Regular / Wisphelm | 1,659.7 ms | 3,997.8 ms |
| Blood / Playwright | 2,309.0 ms | 6,452.7 ms |
| Blood / Wisphelm | 486.8 ms | 3,211.8 ms |

*8 measured runs per combination; Blood 0.0.10, Wisphelm 0.0.3, narrower simple fixture.
**4 measured runs each; Blood 0.0.11, Wisphelm 0.0.4. All timed runs passed.
Sources: [simple results and sampled process-tree memory](../../docs/benchmarks/ghostrun-four-way/README.md),
[complex results](../../docs/benchmarks/ghostrun-four-way/COMPLEX.md) and adjacent
raw JSON. These are full CLI wall-clock medians including fresh browser,
persistence, and report overhead (not isolated language speed). Different
versions and workloads mean the two columns cannot be used as a direct
before/after performance claim. Native v0.0.3 failed the complex readiness
case; v0.0.4 fixed it and passed all 24 browser actions, expected failures,
sequential repeats and four concurrent independent native browsers.

For this narrow fixture, Blood + Wisphelm is promising; for general real-world
QA, keep regular GhostRun + Playwright, and qualify the native combination
only for tested scope. More platform, hostile-page isolation, safe production
site authorization, audited transport and general browser parity remain gates.
This guide does not claim a general speed or memory guarantee.

## Verify the chooser itself

The dependency-light preflight tests cover wrong Chromium version, malformed
runner selection, interactive defaults and choices, refusal of noncanonical
paths/symlinks, isolated private projects, and exclusive file creation (existing
evidence is not overwritten):

```bash
python3 regular/experiments/regular-comparison/verify_chooser.py
```

To verify all four actual combinations, reuse the exact trusted tools above:

```bash
python3 regular/experiments/regular-comparison/verify_chooser.py --live \
 --node "$NODE" --regular-cli "$REGULAR" --blood-cli "$BLOOD" --bridge "$BRIDGE" \
 --wisphelm "$WISP" --chrome "$CHROME"
```

Local verification passed all six preflight cases, four doctor checks and four
real positive demos (30/30 actions each). A deliberate native wrong-price run
exited 1 with one failed action, nine skipped browser actions, both independent
API cases passing, and checked 800×600 PNG/JSON/JUnit evidence. A Wisphelm
0.0.3 version mismatch was refused before fixture launch. All five live runs
retained separate evidence roots. The branch-scoped CI runs the same verifier;
none of these results claims production readiness or a new benchmark.
