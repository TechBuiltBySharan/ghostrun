# GhostRun Blood experiment (0.0.11)

**Research prototype, not a replacement for GhostRun.** The existing CLI, npm package, browser automation, and release workflow stay unchanged. This is an isolated Linux native QA runner pinned to Blood 0.0.26 (x86-64 tested; ARM64 CI gate is experimental). The compiler is pre-alpha and its HTTPS/TLS/crypto are unaudited. No production traffic, credentials or HTTPS are supported here.

## What works

- Read GhostRun-export-style JSON containing a linear sequence of literal HTTP GET, POST, PUT and PATCH requests and supported response assertions against `http://127.0.0.1:<port>/...`. Each request must have one or more assertions before another request or the end; a flow is 2–128 action nodes. Nodes run in array order (as alpha.18 does). If edges are supplied, they must form the complete same linear chain; branches, cycles, partial and duplicate edges are rejected. Validate the entire flow before any network call. A flow is limited to 1 MiB via bounded regular-file reads; symbolic links are rejected.
- POST, PUT and PATCH require an explicit shallow JSON object in `body` (maximum 64 unique fields, 16 KiB encoded text; string, integer, boolean and null values only). GET rejects even a null body. The client supplies JSON content type automatically; optional headers are restricted to literal `Accept: application/json` and, for body methods only, `Content-Type: application/json`. DELETE, arbitrary headers, nested bodies, arrays, authentication, templates and non-loopback URLs are not supported. Use only disposable synthetic fixtures; no real application mutation. Example request node: `{"id":"post","type":"action","action":"http:request","method":"POST","url":"http://127.0.0.1:8765/echo","body":{"id":42,"active":true},"headers":{"Accept":"application/json"}}` followed by status and typed JSON assertions.
- `assert:response` types: `status` (explicit integer `expected`), `status:range` (explicit integer `min` and `max`), `body:contains` (nonempty literal string `expected`), `json:path` (explicit `path` and typed scalar `expected`), `json:exists` (non-null unique field at explicit `path`). Accept the legacy `assert` property or the experimental `assertType` property, but reject conflicting values. JSON paths support simple dot-separated object members (`$.user.id` or `user.id`), not arrays, brackets or wildcards. Typed comparison is deliberately stricter than alpha.18 string coercion: JSON numbers use their exact integer representation, strings must remain strings, and ambiguous duplicate path keys fail. Implicit template substitutions, unknown executable fields, and unsupported actions are refused, never ignored. Explicit typed variables are supported as described below.
- Execute independently supplied flows and return one suite JSON result with pass/fail counters plus per-flow `steps` including sequence, node id, action, status, monotonic elapsed milliseconds and HTTP status (0 if no response). After a failed step, subsequent steps in that flow are marked skipped, without executing their requests; the next independent flow still runs. Output a JUnit testcase per flow, plus an explicit failed validation case for an empty suite. No body contents, headers, or credentials are stored in evidence. HTTP transport is Blood's client with a 2-second total timeout per request and 1 MiB response limit; no redirects or retries.
- Positional CLI: `ghostrun-blood NEW_JUNIT_PATH [FLOW_JSON ...]`. Exit `0` for success, `1` for any failed/invalid/empty suite, `2` for usage or report I/O errors. Existing report destinations are refused; always use a fresh path and consider a run successful only if exit zero and the report exists. `--version` prints the experimental binary version. No AI calls or mutable flow repairs. File paths are explicitly chosen by the user.

## Typed response variables (0.0.6)

Chain requests in one flow without replacing template strings or coercing JSON types. After a successful response assertion, an extraction node captures a single unique dot-path value:

```json
{"id":"capture-id","type":"action","action":"extract:response","path":"$.user.id","variable":"userId"}
```

A later POST/PUT/PATCH may add distinct fields to its shallow JSON object using `bodyVars` (field name to previously declared variable):

```json
{"id":"echo","type":"action","action":"http:request","method":"POST","url":"http://127.0.0.1:8765/echo","body":{"fixed":true},"bodyVars":{"id":"userId"}}
```

A later JSON assertion can use the variable instead of a literal `expected`:

```json
{"id":"match","type":"action","action":"assert:response","assertType":"json:path","path":"$.data.id","expectedVar":"userId"}
```

Every flow is preflighted completely: forward references, variable reassignment, unsafe names, literal/dynamic field collisions, mixed literal/variable expectations, and multiple origins in a variable-bearing flow are rejected before HTTP. Maximum 32 variables per flow; string/integer/boolean/null only, 4 KiB encoded value each, 16 KiB total resolved body. Variable names are ASCII identifiers (at most 64 characters). JSON values are encoded structurally, never through text interpolation. Captures are in-memory for the current case and absent from history/JUnit; failures skip later steps. No external secrets or credential input; do not use this on real endpoints. Variables cannot be used in URLs, headers, paths, selectors, or names; profiles and audited HTTPS remain future work.

## Project workflow (new in 0.0.3)

```sh
# From a project directory with your exported flow files under tests/:
ghostrun-blood init .
ghostrun-blood suite:create . smoke tests/health.flow.json tests/profile.flow.json
ghostrun-blood suite:list .
ghostrun-blood suite:run . smoke
ghostrun-blood history .
ghostrun-blood show . r1798592400000-0123456789abcdef0123456789abcdef
# Or run an ad-hoc group of flows:
ghostrun-blood run . tests/health.flow.json
```

Use the actual run ID returned by a run for `show`. Project initialization creates a distinct `.ghostrun-blood/`, never the existing `.ghostrun/`. Suite manifests hold relative paths only. The path resolver rejects traversal, symbolic links, non-regular inputs and paths under `.ghostrun-blood`; `suite:create` validates every flow before saving the suite and refuses an existing name. It never executes a flow. No edit/delete/reset commands yet; use a new name instead of overwriting. Each execution reads current flow files, creates an exclusive OS-random ID directory with private permissions and appends evidence:

```text
.ghostrun-blood/
  project.json            # versioned marker
  suites/smoke.json        # explicit list of relative flow paths
  runs/<runId>/            # gitignored
    started
    junit.xml
    manifest.json          # suite and per-step JSON
    complete               # written last after evidence is flushed
```

Successful completion is based on exit status and persisted evidence, not mere presence of a directory. `history` labels interrupted, unreadable or discordant XML/manifest records `incomplete`; `show` refuses such a record. Repeated/concurrent runs get separate directories. POSIX evidence files are mode 0600 and directories 0700. This is accidental-failure protection, not a signed tamper-proof ledger or an adversarial filesystem sandbox. Power-loss durability beyond checked file flushes is not yet proven. Keep the project on a trusted local filesystem.

Try the real CLI with the [example](examples/smoke.flow.json). Start the local fixture (`python3 -m http.server 8765 --bind 127.0.0.1 --directory examples`) from the experiment directory, then use a separate new project directory with the example JSON copied to `smoke.flow.json`. Run `ghostrun-blood init .`, `ghostrun-blood suite:create . smoke smoke.flow.json`, `ghostrun-blood suite:run . smoke`, `ghostrun-blood history .`. Stop the fixture when finished.

## Browser adapter (experimental 0.0.4)

The Blood CLI owns flow validation, command execution, project history, and JSON/JUnit. A **pinned Playwright 1.61.1 Node 22+ adapter** owns browser interaction. Only literal, synthetic `http://127.0.0.1:<port>/...` flows are supported; no credentials, real sites, persistent sessions, model calls, downloads, repairs or arbitrary scripts. Use an explicit trusted local Node executable and this repo's adapter script; do not pass an untrusted executable or bridge. The canonical plan is bounded and passed as one argv token (not shell execution), so **never put secrets in fill values or any browser nodes**. Child environment is allowlisted for runtime/browser locating; no API keys inherited intentionally.

```sh
cd browser
npm ci
npx playwright install chromium
cd ..
# PROJECT and FLOW_JSON follow the project-relative conventions above.
./ghostrun_blood browser:run PROJECT /absolute/path/to/node /absolute/path/to/browser/bridge.mjs FLOW_JSON
```

Supported browser steps: `navigate` (url), `click` (selector), `fill` (selector + value), `assert:text` (visible text), `assert:element` (visible selector), `assert:title` and `assert:url` (literal substring). 2–24 ordered steps; first navigation and final assertion required, complete same linear edges or no edges. All navigation targets must share one literal loopback origin. The adapter blocks other HTTP origins, all redirects, WebSockets, service workers and extra popups. No selector healing. This scope is a QA guard, not a security sandbox for hostile web content; the fixture must be trusted, and production sites are not supported.

Browser runs share the native project history. A failure skips later steps, and a local page screenshot (when successfully captured) is written exclusively under that run as a PNG; no screenshot is required if browser startup failed. The native runner checks adapter exit, ordered IDs/statuses and any reported PNG. Missing browser, malformed evidence, timeouts and cross-origin requests fail closed. See [Browser driver decision](BROWSER-DRIVERS.md) for alternatives. API-only `run`/`suite:run` remains backwards compatible; use a typed mixed suite to combine API and browser cases. Old v0.0.3 histories remain readable.

Run `python3 verify_browser.py ./ghostrun_blood` with Chromium installed for the real UI fixture. `--contract-only` tests invalid inputs, invalid adapter responses and actual missing-browser failures without downloading Chromium; it does **not** test real interactions.

## Named mixed API/browser suites (0.0.7)

A single named suite can run ordered independent API and browser flows and persist one outcome:

```sh
ghostrun-blood suite:create-mixed PROJECT smoke api:tests/health.json browser:tests/login.json api:tests/verify.json
ghostrun-blood suite:run PROJECT smoke /absolute/path/to/node /absolute/path/to/browser/bridge.mjs
ghostrun-blood suite:list PROJECT
ghostrun-blood history PROJECT
```

Typed case entries are validated before saving (no execution). A v2 named suite manifest has ordered `cases` with `kind` and project-relative `path`; v1 API-only manifests keep their original format and invocation. At least one browser case is required for the mixed command (browser-only is also allowed). Paths must be distinct and safe; the suite is append-only and cannot overwrite a named suite. The Node/bridge paths are explicitly supplied every run, never stored or obtained from the suite file. Missing tools/invalid manifests are errors before execution, not green runs. Each entry reads the current flow file and validates it against its declared kind. Variables are scoped per case; no sharing browser cookies or API captures across cases.

Cases execute in order; a failing case skips its own later steps but does not prevent other independent cases. The aggregate is green only when every case succeeds. JSON and JUnit share the same ordered cases; screenshots use the 1-based case index (e.g. `browser-2.png` for the second case), even when API cases precede browser cases. Timestamped separate runs, evidence verification, and exclusive append-only storage are shared across legacy and mixed modes. The present adapter launches a fresh browser per browser case; warm pooling, cross-case state and parallel execution are future work.

## Optional native Wisphelm driver (0.0.10)

Playwright remains the default. For the narrow seven-step trusted synthetic fixture, explicitly select Wisphelm **0.0.3** built from source commit `9c3e7b4e17abb102a7b59ef78c348bef1406a13f` of the separate experiment. Use the exact official Linux x86-64 Chrome for Testing headless shell **159.0.8154.112** (archive digest `698e182d4e1144476a76e1453057a7cd8b4a5532270ff8813942df620b02a802`). Wisphelm owns its fresh sandbox-enabled Chrome instance and profile; no Node runtime is required by the native driver. The GhostRun process checks the driver version before running; the driver checks browser version. Version output is not authenticity proof. Use only trusted, separately verified binaries.

```sh
ghostrun-blood suite:run PROJECT smoke --wisphelm-v0.0.3 /absolute/wisphelm /absolute/chrome-headless-shell
ghostrun-blood suite:run PROJECT smoke --playwright-pinned /absolute/node /absolute/bridge.mjs /absolute/chrome-headless-shell
```

The second command uses the **same** pinned sandbox-enabled Chrome and 800x600 viewport at scale 1, with Playwright 1.61.1. It is a comparison mode separate from the legacy explicit Node/bridge invocation. Both options also work as explicit driver arguments before flow paths in `browser:run` and at startup in `mcp:serve`. No flow or MCP caller can select an executable or pass new browser flags.

The 0.0.3 normalized owned-flow contract has the same JSON plan/evidence fields as the Playwright bridge, but Wisphelm currently accepts only one literal loopback `/index` navigation (or `/redirect` for a negative test), simple ID selectors, ASCII step IDs and bounded typed literals. Unsupported plans fail before profile creation; no fallback. Native runner validates status, ordered step evidence and exact screenshot path and PNG signature. Wisphelm writes a PNG under its new private root; GhostRun copies only a bounded, non-symlink PNG from a canonical owned directory into the usual private `browser-N.png` run artifact. Profiles/evidence are retained under a fresh private `/tmp/ghostrun-blood-wisphelm-*`; a private marker in each run identifies the exact root. Nothing is automatically deleted. Only trusted inert test fixtures, no credentials, arbitrary URLs, selectors or JS; forced external termination remains unverified.

`verify_driver_parity.py` runs actual CLI suites twice, then an intentional failure, redirect refusal, invalid selector, version and malformed evidence cases; it checks ordered results, persistent JSON/JUnit, private screenshots and MCP startup driver selections. The dedicated Linux x86-64 CI uses the pinned dependencies and browser sandbox. This is a semantic slice, not a claim of full Playwright parity or speed. ARM64 browser, Windows/macOS, browser-wide hostile-page isolation, and larger workloads remain unverified.

## Complex registration and versioned Wisphelm 0.0.4 (0.0.11)

The 0.0.4 driver is explicitly selected, not a silent replacement for 0.0.3:

```sh
ghostrun-blood suite:run PROJECT smoke --wisphelm-v0.0.4 /absolute/wisphelm /absolute/chrome-headless-shell
```

The CLI requires **exact** 0.0.4 handshake before any suite case runs. The 0.0.3 option and default Playwright remain available. The normalized plan and result format, fixture-only restrictions, sandboxed pinned Chromium 159.0.8154.112, bounded private screenshot copying, and retained profile rules are unchanged. A private per-browser-case version marker records the chosen Wisphelm version. Browser and MCP invocations also accept the explicit versioned driver. A different version is refused, never automatically substituted.

The shared `complex_fixture.py` synthetic registration flow has 24 UI steps with invalid email correction, delayed insertion and readonly access-code fields, dynamic quantities and price, a delayed enabled confirm action, confirmation and exactly one receipt. The harness uses real CLI mixed suites (API–UI–API) through pinned Playwright and 0.0.4, verifies all 24 passing steps and independent APIs, wrong-price failure at step 15, missing control failure at step 18, disabled action failure at step 16, later skips and private PNGs. Two concurrent Wisphelm cases share a project but verify distinct fictional names, private roots and persisted run IDs. A fixed MCP startup executes the same registered suite. This is bounded synthetic actionability parity, not full selector/wait/site parity, load benchmarking, arbitrary credentials, or production readiness.

The complex fixture is shared with the Wisphelm proof. Its CI uses the exact 0.0.4 source commit `1e2e88eb08fab282e7a67a47487fe7d18f6fdbc9` and the existing 0.0.3 compatibility proof, separately compiled with pinned Blood. Only Linux x86-64 real browser parity is claimed after green CI; other platforms and real-world broad support remain future gates.

## Deterministic agents and CI (0.0.8)

For Paperclip or any process runner, invoke `ghostrun-blood suite:run PROJECT NAME` (add explicitly trusted Node/bridge paths for mixed suites). Exit 0 means every case passed, 1 means failed/empty, 2 means invalid usage or evidence I/O. JSON on stdout supplies the run ID, and the persisted JUnit and manifest can be inspected with `show`. No model or API key is needed.

A local stdio MCP endpoint exposes the same persisted outcome through the [MCP 2025-11-25 legacy lifecycle](https://modelcontextprotocol.io/specification/2025-11-25):

```json
{"mcpServers":{"ghostrun-blood":{"command":"/absolute/path/to/ghostrun-blood","args":["mcp:serve","/absolute/path/to/project"]}}}
```

To enable mixed suites, append the explicit trusted absolute Node and Playwright bridge paths at startup. Three tools: `ghostrun_list_suites`, `ghostrun_run_suite` (registered `name` only), `ghostrun_get_run` (valid `runId` only). The server binds one project on launch; tool calls cannot change its root, executable, target URLs or flow contents. The returned summary includes actual run ID, counts and relative JUnit path. Run failures (including empty suites) set `isError: true` and `success: false`; reading a failed historical record can succeed but its persisted verdict remains false. No model calls, external connections, arbitrary shell, suite editing, resource or prompt capabilities. Only synthetic local fixtures are supported. Requests are newline-framed and limited to 64 KiB; invalid, oversized or incomplete input never becomes execution. Requests run serially; asynchronous cancellation, modern stateless MCP, remote transport and authentication are not implemented. Use process exit if a caller needs to interrupt and treat interrupted evidence as incomplete.

The verification harness runs a real native server with live synthetic API cases and the pinned official MCP SDK (test-only dependency, not needed to run the binary). Mixed browser suites also run via MCP in Chromium CI. Paperclip's own application is not installed or verified by this harness.

## Build and validate

Install Clang 16+ and the [Blood 0.0.26 official release](https://github.com/anomalyco/blood/releases/tag/v0.0.26). Verify the release archive's SHA-256 and keep the compiler and its included standard library together. No system-wide installation is required. From this experimental directory:

```sh
blood --version                # 0.0.26
blood pkg fetch                # package.lock is pinned; do not update silently
blood check
blood test
blood lint
blood build -o ghostrun_blood
./ghostrun_blood --version     # 0.0.11
python3 verify.py ./ghostrun_blood
python3 verify_project.py ./ghostrun_blood
```

`verify.py` starts a real ephemeral loopback HTTP server, invokes the built binary, parses JSON and XML, verifies ordered multi-step execution, fail-fast behavior, unsupported/malformed input, timeout, and no calls for invalid flows. Reports remain under a fresh temporary directory; no production inputs are necessary. Optional side-by-side comparison with the already installed **exact** alpha.18 CLI:

```sh
python3 verify.py ./ghostrun_blood --baseline /path/to/node_modules/ghostrun-cli/ghostrun.js --node /path/to/node22
```

This tests comparable pass/fail/empty and multi-step fixture outcomes and compares repeated fresh-process elapsed times for tiny HTTP workloads, not equivalent feature sets. Alpha.18 includes its DB, run manifests and wider engine; this prototype does not. Startup savings are not a full-product or language-speed claim. See [v0.0.1 historical benchmark](BENCHMARK.md).

## Fresh local package (0.0.9)

An experimental Linux archive lets a separate consumer run the native executable without a Blood compiler. No installer runs automatically and no external service or release is created. The optional browser adapter still needs its explicitly installed Node 22+ dependency and Chromium.

Build as above. Obtain the official Blood source at commit `5e39bf1df33b6f948a10ad29dc8060682bf0233d` (tag v0.0.26) for the upstream license notices, then from this directory:

```sh
python3 package_cli.py build ./ghostrun_blood /absolute/path/to/blood-source /trusted/new-output-dir
# Use exact archive path and SHA-256 returned by the build. For transferred
# archives, get the expected SHA-256 separately from a trusted producer.
python3 package_cli.py verify /path/to/archive.tar.gz EXPECTED_SHA256
python3 package_cli.py install /path/to/archive.tar.gz EXPECTED_SHA256 /trusted/new-install-dir
/trusted/new-install-dir/ghostrun-blood --version
```

The output is an explicit allowlist (binary, README/roadmap, examples, optional browser bridge and pinned npm lock, licenses), with a versioned architecture manifest and an external SHA-256. Repackaging the **same compiled binary and inputs** is byte-identical; this does not claim reproducible compiler binaries. The verifier checks the expected archive digest and every member first, rejects special files, duplicate/unknown paths, missing members, architecture and metadata mismatches, and does not perform general archive extraction. Both build and install require a fresh destination under an already existing trusted local directory. An interrupted copy is not a verified install; use another fresh directory. No existing files are replaced. Checksums detect corruption but are not signatures or proof of publisher authenticity. The script is not a sandbox against a hostile local filesystem.

The release-archive test creates a second clean consumer project with only the newly installed binary on PATH (no compiler, Node or source checkout for native API). It runs passing, deliberately failing and empty reports through the real CLI and verifies persisted JSON/JUnit. CI also runs the full native API/project/MCP harness with the installed binary, and uses the installed bridge and lockfile for actual Chromium on Linux x86-64. ARM64 has its own checksum-pinned native/API/MCP CI gate; do not claim browser support on ARM64. Windows and macOS have official compiler archives but no validated product installation here. Host Linux dynamic runtime compatibility outside the tested runners, binary signing, browser provisioning/licensing review and distribution remain release gates.

## Explicitly not supported yet

Arbitrary graph traversal or branching, environment profiles/secrets, auth, arbitrary headers/cookies, DELETE, real targets, HTTPS, general templates, parallel cases, full browser parity, recording, repairs, modern/remote MCP, SQLite database persistence (project-native append-only evidence is supported), load testing, Windows/macOS validation. Never use experimental output as a real production QA gate. Future work: safe audited transport, richer browser driver capability, and cross-platform builds. No npm tag or release is created from this experiment.

See [v0.0.2 multi-step benchmark](BENCHMARK-v0.0.2.md) for measured results and limitations.

Product development and release gates: [ROADMAP.md](ROADMAP.md).
