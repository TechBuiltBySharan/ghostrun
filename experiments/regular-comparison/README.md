# Regular GhostRun driver experiment

Source base: GhostRun 2.0.0-alpha.18 (8258343189909c2f1a523a34b55d9676cb53d5bc).
Optional **experimental-only** CLI execution path. Default behavior is unchanged.
This is not a release or a general-purpose Wisphelm integration.

On Linux, use Node 22, an exact trusted Wisphelm v0.0.3 build from 9c3e7b4e17abb102a7b59ef78c348bef1406a13f, and Chrome for Testing headless shell 159.0.8154.112 (archive SHA256 698e182d4e1144476a76e1453057a7cd8b4a5532270ff8813942df620b02a802).
The branch-only workflow builds and tests these inputs with Chromium sandbox enabled.

```bash
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci
npm run typecheck
npm run build:bin
python3 experiments/regular-comparison/verify.py --node "$(command -v node)" \
  --cli "$PWD/ghostrun.js" --chrome /absolute/path/chrome-headless-shell \
  --wisphelm /absolute/path/wisphelm-blood
```

The verifier creates an isolated mode-0700 /tmp project, no profile, AI off,
no actual credentials or real target. It imports flows and runs actual named
suites using the existing CLI, not merely separate driver adapters:

```bash
node /absolute/path/ghostrun.js suite:run smoke --ci --no-ai --output json --reporter junit --comparison-playwright /absolute/path/chrome-headless-shell
node /absolute/path/ghostrun.js suite:run smoke --ci --no-ai --output json --reporter junit --comparison-wisphelm /absolute/path/wisphelm-blood /absolute/path/chrome-headless-shell
```

The browser flow traverses navigate, fill, click, text, title, URL and element
assertions. API flows use GET and typed status/JSON assertions. Both drivers use
the same fixture, viewport (800x600), explicit sandbox and failure-only screenshot
policy. Regular GhostRun persists suite JUnit, run manifests, JSONL step records and
screenshots; deliberate assertion failure must skip later steps without skipping
the next independent flow. The proof also exercises wrong API assertion, refused
redirect, invalid graph and unsupported flag. Logs remain in the private disposable
directory, with no deletion performed by the verifier.

Restrictions: explicit local-only fixture URLs, small linear graphs, no login,
cookies, custom launch flags, arbitrary JavaScript, remote origins, profiles,
secrets, API POST, video/trace, parallel runs or saved sessions. Trusted binaries
and same-user local environment are prerequisites; this is not a hardened
multi-tenant sandbox. Wisphelm abrupt parent termination/process-group cleanup
is not proved. Browser launches are cold, and shell-to-exit time includes each
runner's real persistence/report overhead. Do not interpret it as a pure language
benchmark or claim browser-wide memory from process RSS. Separate performance
benchmarks require paired rotated trials, warmup, raw samples, and correctness
gates; this verifier is not a speed test.

## Complex registration coverage (Wisphelm 0.0.4)

The existing v0.0.3 comparison flag remains available; the new opt-in
`--comparison-wisphelm-v0.0.4 WISPHELM_ABS CHROME_ABS` refuses any other
version. The newer native driver fixes a real v0.0.3 readiness failure at
step 9 (delayed read-only access field) by waiting before dispatching actions.

The shared `complex_fixture.py` is an identical trusted, synthetic 24-step
registration/order flow: validation, a delayed editable field, quantity and
price, review, delayed confirmation, one receipt, and final element/title/URL
checks. `verify_complex.py` invokes the actual regular CLI with both drivers,
including API cases before and after the browser. Both positive runs must pass
all 24 browser steps; wrong price (#15), redirect (#1), missing confirm (#18),
and disabled review (#16) must fail exactly there, preserve screenshots when
safe, skip subsequent browser steps, and allow the final independent API.

```sh
python3 experiments/regular-comparison/verify_complex.py --node "$(command -v node)" \
 --cli "$PWD/ghostrun.js" --chrome /absolute/path/chrome-headless-shell \
 --wisphelm /absolute/path/wisphelm-v0.0.4
```

This verifier passed locally; branch-specific CI pins the actual Wisphelm
v0.0.4 source. This is not a performance benchmark. The earlier 0.0.3 timings
remain honest historical evidence of the narrower seven-step fixture. Existing
CLI/Playwright default, released artifacts, and master remain unchanged.

Exact v0.0.4 source: `1e2e88eb08fab282e7a67a47487fe7d18f6fdbc9`.
The original opt-in v0.0.3 simple fixture remains independently exercised.

## Mythkeel chooser

For one interactive or scripted way to select all four experimental runner/driver
combinations, see [Mythkeel setup and demo](MYTHKEEL.md). The helper validates
explicit local builds and executes a real mixed API/browser/API demo, retaining
separate JSON/JUnit with checked pass/fail evidence; it never downloads tools or
changes an existing project. The released GhostRun CLI remains unchanged.
