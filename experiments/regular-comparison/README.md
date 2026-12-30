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
