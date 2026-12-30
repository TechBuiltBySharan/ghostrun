# GhostRun Blood experiment (0.0.1)

**Research prototype, not a replacement for GhostRun.** The existing CLI, npm package, browser automation, and release workflow stay unchanged. This is a deliberately narrow, isolated Linux x86-64 native vertical slice, pinned to Blood 0.0.26. The compiler is pre-alpha and its HTTPS/TLS/crypto are unaudited. No production traffic, credentials, or HTTPS are supported here.

## What works in this slice

- Read GhostRun-export-style JSON fixtures with one literal `http://127.0.0.1:<port>/...` GET and one status-code assertion (`assertType: "status"` or legacy `assert: "status"`). Accept an empty edge list or one edge connecting the request to the assertion, but reject other graph shapes and unknown node fields. This makes the supported subset explicit rather than pretending feature parity.
- Run a sequence of input files independently and return one JSON result with suite/flow pass-fail counters. Output one JUnit testcase per flow. Empty suites and invalid files are failures, not passes. HTTP transport is Blood's own client with a two-second total timeout, bounded response body, no redirects or retries; the parser refuses non-loopback targets.
- Positional CLI: `ghostrun-blood NEW_JUNIT_PATH [FLOW_JSON ...]`. Exit `0` for success, `1` for any failed/invalid/empty suite, `2` for usage or report I/O errors. Existing report destinations are refused; always use a fresh path and consider a run successful only if exit zero and the report exists. No AI calls or mutable flow repairs. File paths are explicitly chosen by the user.

## Build and validate

Install Clang 16+ and the [Blood 0.0.26 official release](https://github.com/anomalyco/blood/releases/tag/v0.0.26). Verify the release archive's SHA-256 and keep the compiler and its included standard library together. No system-wide installation is required. From this experimental directory:

```sh
blood --version                # 0.0.26
blood pkg fetch                # package.lock is pinned; do not update silently
blood check
blood test
blood lint
blood build -o ghostrun_blood
python3 verify.py ./ghostrun_blood
```

`verify.py` starts a real ephemeral loopback HTTP server, invokes the built binary, parses JSON and XML, verifies failures and checks unsupported flows issue no HTTP requests. Test outputs remain under a fresh temporary directory; no production inputs are necessary. Optional side-by-side comparison with the already installed **exact** alpha.18 CLI:

```sh
python3 verify.py ./ghostrun_blood --baseline /path/to/node_modules/ghostrun-cli/ghostrun.js --node /path/to/node22
```

This compares repeated fresh-process elapsed times for one tiny HTTP test, not equivalent feature sets. Alpha.18 includes its DB, run manifests and wider engine; this prototype does not. Startup savings are a hypothesis, not a full-product or language-speed claim.

## Explicitly not supported yet

Multi-action graph traversal, profiles/secrets, headers, request bodies, cookies, authentication, non-GET methods, arbitrary URLs, HTTPS, parallel runs, browser actions, recording, repairs, MCP, SQLite run/history persistence, load testing, screenshots and Windows/macOS validation. Never use experimental output as a real production QA gate. Future work: add fixture-based feature parity one step at a time, use a vetted HTTP/TLS transport before broadening network support, keep Playwright as a bridge for browser tests, and verify Windows and Linux builds before considering any packaging. No npm tag or release is created from this experiment.

See [initial benchmark notes](BENCHMARK.md) for raw measurements and limitations.
