# GhostRun Blood experiment (0.0.2)

**Research prototype, not a replacement for GhostRun.** The existing CLI, npm package, browser automation, and release workflow stay unchanged. This is an isolated Linux x86-64 native API runner pinned to Blood 0.0.26. The compiler is pre-alpha and its HTTPS/TLS/crypto are unaudited. No production traffic, credentials or HTTPS are supported here.

## What works

- Read GhostRun-export-style JSON containing a linear sequence of literal HTTP GET requests and supported response assertions against `http://127.0.0.1:<port>/...`. Each request must have one or more assertions before another request or the end; a flow is 2–128 action nodes. Nodes run in array order (as alpha.18 does). If edges are supplied, they must form the complete same linear chain; branches, cycles, partial and duplicate edges are rejected. Validate the entire flow before any network call. A flow is limited to 1 MiB of input text after reading.
- `assert:response` types: `status` (explicit integer `expected`), `status:range` (explicit integer `min` and `max`), `body:contains` (nonempty literal string `expected`), `json:path` (explicit `path` and typed scalar `expected`), `json:exists` (non-null unique field at explicit `path`). Accept the legacy `assert` property or the experimental `assertType` property, but reject conflicting values. JSON paths support simple dot-separated object members (`$.user.id` or `user.id`), not arrays, brackets or wildcards. Typed comparison is deliberately stricter than alpha.18 string coercion: JSON numbers use their exact integer representation, strings must remain strings, and ambiguous duplicate path keys fail. Template substitutions, unknown executable fields, and unsupported actions are refused, never ignored.
- Execute independently supplied flows and return one suite JSON result with pass/fail counters plus per-flow `steps` including sequence, node id, action, status, monotonic elapsed milliseconds and HTTP status (0 if no response). After a failed step, subsequent steps in that flow are marked skipped, without executing their requests; the next independent flow still runs. Output a JUnit testcase per flow, plus an explicit failed validation case for an empty suite. No body contents, headers, or credentials are stored in evidence. HTTP transport is Blood's client with a 2-second total timeout per request and 1 MiB response limit; no redirects or retries.
- Positional CLI: `ghostrun-blood NEW_JUNIT_PATH [FLOW_JSON ...]`. Exit `0` for success, `1` for any failed/invalid/empty suite, `2` for usage or report I/O errors. Existing report destinations are refused; always use a fresh path and consider a run successful only if exit zero and the report exists. `--version` prints the experimental binary version. No AI calls or mutable flow repairs. File paths are explicitly chosen by the user.

## Build and validate

Install Clang 16+ and the [Blood 0.0.26 official release](https://github.com/anomalyco/blood/releases/tag/v0.0.26). Verify the release archive's SHA-256 and keep the compiler and its included standard library together. No system-wide installation is required. From this experimental directory:

```sh
blood --version                # 0.0.26
blood pkg fetch                # package.lock is pinned; do not update silently
blood check
blood test
blood lint
blood build -o ghostrun_blood
./ghostrun_blood --version     # 0.0.2
python3 verify.py ./ghostrun_blood
```

`verify.py` starts a real ephemeral loopback HTTP server, invokes the built binary, parses JSON and XML, verifies ordered multi-step execution, fail-fast behavior, unsupported/malformed input, timeout, and no calls for invalid flows. Reports remain under a fresh temporary directory; no production inputs are necessary. Optional side-by-side comparison with the already installed **exact** alpha.18 CLI:

```sh
python3 verify.py ./ghostrun_blood --baseline /path/to/node_modules/ghostrun-cli/ghostrun.js --node /path/to/node22
```

This tests comparable pass/fail/empty and multi-step fixture outcomes and compares repeated fresh-process elapsed times for tiny HTTP workloads, not equivalent feature sets. Alpha.18 includes its DB, run manifests and wider engine; this prototype does not. Startup savings are not a full-product or language-speed claim. See [v0.0.1 historical benchmark](BENCHMARK.md).

## Explicitly not supported yet

Arbitrary graph traversal or branching, profiles/secrets, auth, headers, request bodies, cookies, non-GET methods, arbitrary URLs, HTTPS, template variables/extractors, parallel runs, browser actions, recording, repairs, MCP, SQLite run/history persistence, load testing, screenshots, Windows/macOS validation. Never use experimental output as a real production QA gate. Future work: persistence and richer HTTP semantics with equivalent evidence, audited transport before broadening network support, a Playwright bridge, and cross-platform builds. No npm tag or release is created from this experiment.

See [v0.0.2 multi-step benchmark](BENCHMARK-v0.0.2.md) for measured results and limitations.
