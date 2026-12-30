# Wisphelm: native browser controller proof

Working name **Wisphelm**, part of the proposed Mythkeel QA suite by BuiltBySharan. The initial verified source retains its internal phantom_blood package identifier until a later tested rename.

Version **0.0.2** is an isolated Linux x86-64 proof, not a product release or browser engine. It sends Chrome DevTools Protocol (CDP) requests directly over Blood's native WebSocket client. The native controller now owns browser launch, discovery and process-group cleanup; it requires neither Node.js, Playwright, Selenium, Go nor an AI runtime. Python is only the development verification harness and synthetic fixture server.

## Native-owned mode (0.0.2)

A trusted, checksum-verified Chrome for Testing headless shell installation is supplied explicitly (see Build). Provide a private, canonical temporary directory under /tmp/; Wisphelm creates a separate unpredictable 0700 run directory and profile for every invocation. Never pass a personal browser profile.

    # FIXTURE must already be running as a trusted inert loopback HTTP fixture.
    ./phantom-blood owned-run /absolute/path/chrome-headless-shell /tmp/your-private-run-root http://127.0.0.1:PORT/fixture 'Expected title'

- Absolute regular executable with fixed basename and exact version 159.0.8154.112; no shell evaluation or caller-supplied Chrome arguments. Version output is a compatibility check, not authentication of the executable; trust and verify its archive before invocation.
- Native Blood process supervision with a fresh profile, explicit minimal child environment, sandbox left enabled, ephemeral loopback-only debugging, and background networking disabled.
- Bounded, no-follow read of the new profile's DevToolsActivePort; strict numeric port and browser UUID. Native HTTP discovery checks matching browser/version information through /json/version and exactly one about:blank page with a matching same-port page endpoint through /json/list. Discovery follows no redirects. Only the verified page endpoint is used.
- Linear owned process-group handle is consumed on success and failure; no browser is detached. The launcher terminates and reaps its own group and leaves the isolated profile directory intact (nothing is deleted automatically). The 0600 owner.pid marker is private diagnostics only; the launcher does not rely on a PID string to terminate children.
- Startup wait 8 seconds; discovery requests each bounded to 1.5 seconds and 64 KiB; existing CDP deadline remains 5 seconds. Profile, binary, launch and discovery failures produce a nonzero result. The earlier explicit CDP address CLI remains a low-level trusted fixture/mock entry point; it does not establish browser ownership.

## Verified CDP slice (retained from 0.0.1)

- Explicit trusted disposable page WebSocket address with a literal loopback IP and a fixed `/devtools/page/<id>` form. No browser-wide endpoint, domain name, HTTPS/WSS or external URL accepted.
- Fixed CDP methods: `Page.enable`, `Page.navigate`, and `Runtime.evaluate`. Only the trusted local `http://127.0.0.1:<port>/fixture` URL is supported. The expression reads document URL, title, and readiness; it is not supplied by the caller.
- Waits for the exact fixture document to be complete before comparing its title. A successful CDP reply alone is not a passed test.
- Handles interleaved event messages; rejects wrong/duplicate IDs, malformed JSON, error response, wrong origin, and invalid inputs. Complete protocol frames and messages are limited to 64 KiB. Connect timeout 1.5 s, command sequence deadline 5 s, WebSocket close 200 ms.
- Emits one JSON evidence record, with no document values, body, credentials or browser debug URL. Exit 0 = passed; exit 1 = test/connection/protocol failure; exit 2 = invalid CLI arguments/output failure.

**Security boundary:** test-owned Chrome with the official pinned archive and a trusted inert fixture only. Native mode associates its discovery endpoint with the private profile of its newly spawned browser and rejects mismatches, but does not establish cryptographic endpoint identity or defend against an adversary running as the same OS user. Chrome's sandbox is never disabled. The fixture has no scripts, remote resources or redirects and sends restrictive CSP. Arbitrary URLs, external TLS/WSS, hostile pages and credential use are unsupported. Discovery rejects HTTP redirects, but browser-wide egress isolation is not proven. Cleanup is tested for normal completion and controlled failures; forced external process termination or hostile children escaping the owned group are not yet proven. Blood is pre-alpha and its crypto/TLS are unaudited.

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
python3 verify_owned.py ./phantom-blood --chrome /absolute/path/chrome-headless-shell
```

The legacy test harness owns its browser and fixture; the new owned-mode test harness supplies only a trusted executable, inert fixture and private temporary root to the native CLI. It verifies the CLI's distinct private profiles, reaped leaders, no remaining live members of its recorded process group, and closed debugging ports. Test-owned temporary evidence remains intact. Browser launches require a compatible Linux host; no sandbox bypass. Unit and mock tests do not prove real Chromium behavior by themselves.

## Verification (2026-12-30)

**0.0.2:** Blood check, three unit tests and zero lint findings. Existing eight mock cases, four address preflights, and real legacy Chromium passing and wrong-title flows still pass. Native owned launch path has four input rejection cases (no profile creation), nine synthetic startup/discovery failure cases, and genuine Chrome pass/wrong-title runs with two inert fixture HTTP requests, distinct private profiles, closed debugging ports and no live owned process-group members. Synthetic grandchildren are stopped by the owned supervisor, including timeout and malformed/mismatched/startup failures. No failed case reports success. Measured runtime includes process startup and cleanup; no Playwright speed claim.

**0.0.1 baseline:**

- Blood check: pass; unit test: 1 pass; lint: zero findings; native build: 1,523,272 bytes.
- Mock: eight named cases, pass and deliberately wrong title, wrong and duplicate response IDs, malformed JSON, navigation error, wrong document URL, and no-response timeout. Four invalid address cases reject before connecting. Mock generated zero real HTTP fixture hits.
- Timeout failed closed in ~5.2 s.
- Actual Chrome for Testing 159.0.8154.112, sandbox left enabled: pass (exit 0), wrong title (exit 1), two actual fixture HTTP requests, fresh profile, no Node/Playwright, and browser process cleaned up. Two independent test-harness runs succeeded. Measured native invocation wall times varied; not a browser-speed benchmark or comparison with Playwright.

## Next engineering gates

1. Native owned supervisor established in 0.0.2. Harden graceful close, forced interruption/OS portability, authenticated target ownership and browser-wide egress boundaries.
2. Add *typed* basic actions (element lookup, click, fill and strict assertions). Handle lifecycle races/disappearing elements, CDP sessions/frames, DOM/Runtime errors, screenshot size/path policy, and blocked redirects/resources. Do not expose raw JS or arbitrary CDP methods.
3. Version a portable adapter contract, replay the same seven-step GhostRun fixture through both this driver and Playwright, compare pass/failure/timeout and evidence parity. Keep Playwright default until that passes.
4. Test cold and warm runs, memory and process cleanup under repeat/concurrent workloads, then Windows/macOS; keep output clear about CDP/Chromium-only coverage. Decide if standalone project versus adapter after the proof; do not claim superiority before equal-work measurements.
