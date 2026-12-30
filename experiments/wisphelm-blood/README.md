# Wisphelm: native browser controller proof

Working name **Wisphelm**, part of the proposed Mythkeel QA suite by BuiltBySharan. The initial verified source retains its internal phantom_blood package identifier until a later tested rename.

Version **0.0.1** is an isolated Linux x86-64 proof, not a product release or browser engine. It sends Chrome DevTools Protocol (CDP) requests directly over Blood's native WebSocket client. No Node.js, Playwright, Selenium, Go or AI runtime is used for the native controller. Python is only the development verification harness, disposable browser launcher, and synthetic HTTP/CDP test server.

## Verified slice

- Explicit trusted disposable page WebSocket address with a literal loopback IP and a fixed `/devtools/page/<id>` form. No browser-wide endpoint, domain name, HTTPS/WSS or external URL accepted.
- Fixed CDP methods: `Page.enable`, `Page.navigate`, and `Runtime.evaluate`. Only the trusted local `http://127.0.0.1:<port>/fixture` URL is supported. The expression reads document URL, title, and readiness; it is not supplied by the caller.
- Waits for the exact fixture document to be complete before comparing its title. A successful CDP reply alone is not a passed test.
- Handles interleaved event messages; rejects wrong/duplicate IDs, malformed JSON, error response, wrong origin, and invalid inputs. Complete protocol frames and messages are limited to 64 KiB. Connect timeout 1.5 s, command sequence deadline 5 s, WebSocket close 200 ms.
- Emits one JSON evidence record, with no document values, body, credentials or browser debug URL. Exit 0 = passed; exit 1 = test/connection/protocol failure; exit 2 = invalid CLI arguments/output failure.

**Security boundary:** this is for a trusted inert fixture and a disposable test-owned browser only. The caller must supply the test-owned page endpoint. Loopback string validation is not proof of profile ownership, and not a browser/network sandbox against hostile content. The launcher starts Chrome with its sandbox enabled, a fresh temporary profile, no personal credentials or inherited provider environment, ephemeral debugging on loopback, and background networking disabled. The fixture has no scripts, remote resources or redirects and sends restrictive CSP. No production TLS or arbitrary navigation is supported. A network-egress sandbox has not been proven; hostile pages are out of scope. Blood is pre-alpha and its crypto/TLS are unaudited.

## Build

Use the official Blood **0.0.26** Linux x86_64 archive and a supported Clang compiler; tested with Clang 19.1.7. Official Blood release archive SHA-256 recorded from the upstream artifact:
`48d8559540831112ae35d5699db990eec5176566eee8e3ac29505fd34e62c1e6`.
Dependencies are pinned in the lock to upstream commit `5e39bf1df33b6f948a10ad29dc8060682bf0233d`.

From this directory, with Blood installed and compiler configured:

```sh
blood pkg fetch
blood check
blood test
blood lint
blood build -o ./phantom-blood
python3 verify.py ./phantom-blood             # mock CDP protocol contract
```

To verify a *real* browser, download and extract the exact official Chrome for Testing **159.0.8154.112** headless shell for Linux64 in a temporary directory (no global browser replacement). Official URL:

`https://storage.googleapis.com/chrome-for-testing-public/159.0.8154.112/linux64/chrome-headless-shell-linux64.zip`

Observed SHA-256 for the downloaded HTTPS artifact: `698e182d4e1144476a76e1453057a7cd8b4a5532270ff8813942df620b02a802` (an observed reproducibility hash, not a vendor signature).

```sh
python3 verify.py ./phantom-blood --chrome /absolute/path/chrome-headless-shell
```

The test harness owns the fixture, newly created browser process group, and profile. It stops only its own browser at the end, leaves temporary evidence intact, and refuses to bypass the browser sandbox. Browser launches require a compatible host. Unit and mock tests do not prove real Chromium behavior by themselves.

## Verification (2026-12-30)

- Blood check: pass; unit test: 1 pass; lint: zero findings; native build: 1,523,272 bytes.
- Mock: eight named cases, pass and deliberately wrong title, wrong and duplicate response IDs, malformed JSON, navigation error, wrong document URL, and no-response timeout. Four invalid address cases reject before connecting. Mock generated zero real HTTP fixture hits.
- Timeout failed closed in ~5.2 s.
- Actual Chrome for Testing 159.0.8154.112, sandbox left enabled: pass (exit 0), wrong title (exit 1), two actual fixture HTTP requests, fresh profile, no Node/Playwright, and browser process cleaned up. Two independent test-harness runs succeeded. Measured native invocation wall times varied; not a browser-speed benchmark or comparison with Playwright.

## Next engineering gates

1. Move browser launch, ephemeral profile lifecycle, target discovery and bounded process-group cleanup into a native Blood-owned supervisor; strengthen authenticated/local target ownership and egress boundaries.
2. Add *typed* basic actions (element lookup, click, fill and strict assertions). Handle lifecycle races/disappearing elements, CDP sessions/frames, DOM/Runtime errors, screenshot size/path policy, and blocked redirects/resources. Do not expose raw JS or arbitrary CDP methods.
3. Version a portable adapter contract, replay the same seven-step GhostRun fixture through both this driver and Playwright, compare pass/failure/timeout and evidence parity. Keep Playwright default until that passes.
4. Test cold and warm runs, memory and process cleanup under repeat/concurrent workloads, then Windows/macOS; keep output clear about CDP/Chromium-only coverage. Decide if standalone project versus adapter after the proof; do not claim superiority before equal-work measurements.
