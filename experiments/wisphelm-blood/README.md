# Wisphelm: native browser controller proof

Working name **Wisphelm**, part of the proposed Mythkeel QA suite by BuiltBySharan. The initial verified source retains its internal phantom_blood package identifier until a later tested rename.

Version **0.0.4** is an isolated Linux x86-64 proof, not a product release or browser engine. It sends Chrome DevTools Protocol (CDP) requests directly over Blood's native WebSocket client. The native controller now owns browser launch, discovery and process-group cleanup; it requires neither Node.js, Playwright, Selenium, Go nor an AI runtime. Python is only the development verification harness and synthetic fixture server.

## Complex synthetic browser journey (0.0.4)

The 24-step registration/order fixture is shared through `complex_fixture.py`. It
validates an invalid email, corrects it, moves through three UI stages, waits for
an asynchronously inserted read-only input to become editable, adjusts ticket
quantity and subtotal, waits for an initially disabled confirmation control, then
checks attendee identity, total, exactly one receipt, title, URL and visible
confirmation. All targets are synthetic trusted loopback pages.

Baseline v0.0.3 failed step 9 (the delayed access-code input) and skipped 15
remaining steps; the identical pinned Chromium/Playwright reference completed all
24 steps. 0.0.4 polls bounded pre-action readiness using the existing shared
per-step/case deadline. Clicks require one visible, enabled, non-inert target and
two stable unobscured hit-test coordinates; fill waits for a unique visible
editable text input and then rechecks identity while focusing. No completed
input/click is replayed; transport and post-dispatch failures remain failures.
This is a limited actionability improvement, not general Playwright parity.
A target may still change between the final hit-test and physical dispatch.

```bash
python3 verify_complex.py ./phantom-blood --chrome /absolute/path/chrome-headless-shell --reference-node "$(command -v node)" --parallel 4
```

The verifier's baseline option expects the old native failure while validating
the reference pass. The normal run exercises pass, wrong price, redirect,
missing confirmation and disabled review, three sequential native repeats,
and four fresh independent concurrent browsers for each engine. Each run has a
unique attendee and isolated profile; exact receipt and count assertions guard
against duplicate actions and stale state. Owned native process group and debug
port must close even on failure. Negative PNGs require 800x600 PNG, mode 0600;
no pass screenshot, and no redirected forbidden-fixture requests. The verifier
retains private evidence and results. Timings are diagnostic only, not a ranking.

**Local evidence:** the direct complex verifier completed 21 runs: five scenarios
per engine, three additional native repeats, and four concurrent browsers per
engine. Both engines passed the full journey for all positive runs, expected
failure/skip positions for negative runs, and made zero requests to the forbidden
server. Every native owned run passed process-group and debugging-port closure
checks. Compiler check, four existing Blood tests and lint (zero findings)
passed. This is functional/stress evidence, not a speed ranking.

## Native typed browser flows (0.0.3)

The new owned-flow command accepts the normalized, bounded GhostRun browser-plan JSON used at the driver boundary. Existing owned-run and the original low-level trusted CDP mock entry point remain available. Example command (the JSON is one argument; use a trusted fixture and a private canonical /tmp/ root):

    ./phantom-blood owned-flow /absolute/path/chrome-headless-shell /tmp/private-root '{"name":"fixture","origin":"http://127.0.0.1:8765","steps":[{"id":"go","kind":"navigate","url":"http://127.0.0.1:8765/index","selector":"","value":""},{"id":"title","kind":"assert:title","url":"","selector":"","value":"QA fixture"}]}'

- Exact field validation, literal IPv4 loopback origin, 2–24 steps, one navigation at the beginning, last step an assertion, unique ASCII IDs, and simple literal #id selectors. Whole plan preflight rejects unsupported fields/actions, templates, duplicate IDs, invalid selectors and non-fixture targets before profile creation. Plan maximum 16 KiB, typed value maximum 256 bytes.
- Supported actions: navigate to the trusted /index fixture (or /redirect for the refusal test), fill one visible text input, click a uniquely located visible ID element, assert visible leaf text substring, title substring (case-insensitive), same-document URL substring, and visible ID element. Fill uses a fixed focus/select expression and native CDP Input.insertText/Backspace; click dispatches actual CDP mouse input. Fixed expressions use JSON-encoded typed literals. No caller scripts, raw CDP methods, arbitrary CSS, iframes, popup/download or general website support.
- Native request-stage Fetch interception permits only the one GET fixture document and optional same-origin favicon; unexpected requests are failed, including redirect requests. CDP Network response evidence requires the exact document URL and 2xx response. The page location is rechecked after each action; service-worker bypass is enabled. Cross-origin redirect refusal has been tested before the second local server receives a request. These are bounded trusted-fixture guards, not a comprehensive hostile-page/browser-wide egress sandbox.
- Per-step evidence has ordered IDs, action, status, duration and an explicit failure or skipped reason. A failed action skips later steps; the aggregate exit code is nonzero. Text/visible-element assertions have a 3-second budget; navigation has 5 seconds; the case execution budget is 20 seconds. Native actionability is narrower than Playwright; complex auto-wait and selector semantics remain future work.
- On an assertion/action failure while still on the allowed completed fixture, a bounded PNG may be captured to a new 0600 failure.png file in that run's own private directory. Validate the PNG signature and maximum 5 MiB size before exclusive write. JSON returns a relative run-leaf/failure.png path. No screenshots for a blocked origin, no arbitrary output paths, no deletion or overwrite. Do not supply credentials or sensitive pages.

### Shared E2E comparison

verify_flow.py contains the exact minimal seven-step HTML and action sequence from GhostRun commit 5b388de6ff1c5b8f3e7ff24fe17d3367f4664562. The copied reference bridge uses the same locked Playwright 1.61.1 package, with only explicit pinned Chromium executable, sandbox enabled and viewport 800 x 600 at scale 1 added for the comparison. Both run a new browser per scenario and get the same normalized plan and HTML. Both pass the seven-step form interaction, deliberately fail and skip after the wrong text check, and refuse cross-origin redirect without contacting the second fixture. The suite also checks a quoted literal input and private screenshot evidence. No browser CDN download is needed: use the already checksum-pinned Chrome for Testing archive described below.

    # Native-only UI verification
    python3 verify_flow.py ./phantom-blood --chrome /absolute/path/chrome-headless-shell
    # Optional compared reference; test-only lockfile, not a native dependency
    (cd reference && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --ignore-scripts --no-audit --no-fund)
    python3 verify_flow.py ./phantom-blood --chrome /absolute/path/chrome-headless-shell --reference-node /absolute/path/node

Both engines are evaluated for semantic pass/fail/skip parity and screenshot evidence, **not a speed benchmark**. The harness records full subprocess wall time, including launch and cleanup; the drivers' internal timing boundaries, request implementations and broader capabilities differ. The reference package is test-only. See reference/README.md for provenance.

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

**0.0.3:** Compiler check and four unit tests passed; lint zero. Shared real E2E proves native/Playwright semantic parity for the small seven-step loopback fixture, including actual input, click and four assertions, deliberate wrong text fail+skip, cross-origin redirect refusal without a second fixture hit, and private PNG evidence verified. Nine malformed native plans refuse before profile creation. Prior standalone and owned launcher proofs are retained. CI uses the same official pinned Chromium executable and sandbox remains enabled.


**0.0.2:** Blood check, three unit tests and zero lint findings. Existing eight mock cases, four address preflights, and real legacy Chromium passing and wrong-title flows still pass. Native owned launch path has four input rejection cases (no profile creation), nine synthetic startup/discovery failure cases, and genuine Chrome pass/wrong-title runs with two inert fixture HTTP requests, distinct private profiles, closed debugging ports and no live owned process-group members. Synthetic grandchildren are stopped by the owned supervisor, including timeout and malformed/mismatched/startup failures. No failed case reports success. Measured runtime includes process startup and cleanup; no Playwright speed claim.

**0.0.1 baseline:**

- Blood check: pass; unit test: 1 pass; lint: zero findings; native build: 1,523,272 bytes.
- Mock: eight named cases, pass and deliberately wrong title, wrong and duplicate response IDs, malformed JSON, navigation error, wrong document URL, and no-response timeout. Four invalid address cases reject before connecting. Mock generated zero real HTTP fixture hits.
- Timeout failed closed in ~5.2 s.
- Actual Chrome for Testing 159.0.8154.112, sandbox left enabled: pass (exit 0), wrong title (exit 1), two actual fixture HTTP requests, fresh profile, no Node/Playwright, and browser process cleaned up. Two independent test-harness runs succeeded. Measured native invocation wall times varied; not a browser-speed benchmark or comparison with Playwright.

## Next engineering gates

1. Native owned supervisor established in 0.0.2. Harden graceful close, forced interruption/OS portability, authenticated target ownership and browser-wide egress boundaries.
2. Basic typed actions and same-fixture failure screenshots are verified in 0.0.3; expand actionability, lifecycle races/disappearing elements, CDP sessions/frames, and bounded per-target resource policy. Do not expose raw JS or arbitrary CDP methods.
3. Seven-step semantic comparison established; version and integrate the portable adapter interface with GhostRun, broaden parity fixtures and retain Playwright default until those pass.
4. Test cold and warm runs, memory and process cleanup under repeat/concurrent workloads, then Windows/macOS; keep output clear about CDP/Chromium-only coverage. Decide if standalone project versus adapter after the proof; do not claim superiority before equal-work measurements.


## Separate context-reuse experiment

See [native browser-process reuse proof](REUSE-PROOF.md) for the isolated additive
context lifecycle proof. It does not change the existing GhostRun browser driver contract.
