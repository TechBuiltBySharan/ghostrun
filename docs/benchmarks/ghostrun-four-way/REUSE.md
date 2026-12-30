# Browser-process reuse study (standalone, 2026-12-30)

A fresh browser **context** per test, not a fresh browser **process**, is standard Playwright isolation. See [Playwright fixtures](https://playwright.dev/docs/api/class-fixtures#fixtures-browser) and [isolation](https://playwright.dev/docs/browser-contexts). We investigated the same lifecycle in Wisphelm.

## Observations

Each mode completed two 25-case batches, all 200 cases and 1,400 seven-step actions passed, with 50 requests and 50 closed contexts per mode. Both drivers used the same exact seven-step fixture bytes, pinned sandbox-enabled Chromium 159.0.8154.112, 800x600 viewport.

| Standalone driver | Fresh process (50 cases) | Reused process (50 cases) | Within-driver improvement |
| --- | ---: | ---: | ---: |
| Playwright 1.61.1 | 18.4651 s | 12.8700 s | 1.43x throughput |
| Wisphelm context-reuse experiment | 14.9434 s | 7.0469 s | 2.12x throughput |

Each fresh mode launches 50 browsers; reuse mode launches 2, one per 25-case batch. Both use new contexts and pages each case, not shared login or storage. Separate deliberate failure and state-poisoning functional tests passed for both. Wisphelm's native test also verified eventual process-group and debug-port closure, including a short bounded poll after an untimed preflight observed a live descendant immediately after exit.

The Playwright run order was fresh→reuse→reuse→fresh; Wisphelm reuse→fresh→fresh→reuse; runs sequential on a recovered Linux x86-64 cloud host. This is **not** GhostRun CLI throughput, nor a general Playwright replacement comparison. While the native reused-mode time was about 45% lower on the same fixture, the driver harnesses have different implementation details and safeguards: Playwright intercepts and fulfils loopback HTTP, blocks WebSockets and service workers, and checks browser disconnect; Wisphelm uses its native typed CDP actions, checks context/target membership and eventual owned-process shutdown. Neither identical overhead nor cross-driver run order was controlled; compare within each driver first. This does not establish isolation against hostile pages or support for other platforms, parallel contexts or complex applications.

## Reproduction and evidence

Playwright: pinned Node v22.24.0, Playwright 1.61.1 installed locally and explicit pinned Chrome for Testing binary. [Harness](playwright-reuse-proof.mjs), [counterbalanced per-case measurements](playwright-reuse-results.json), [functional proof](playwright-reuse-isolation.json).

```sh
node playwright-reuse-proof.mjs --mode proof --chrome /absolute/chrome-headless-shell --playwright /absolute/node_modules/playwright --output /tmp/new-proof
node playwright-reuse-proof.mjs --mode fresh --count 25 --order 1 --chrome /absolute/chrome-headless-shell --playwright /absolute/node_modules/playwright --output /tmp/new-fresh1
node playwright-reuse-proof.mjs --mode reuse --count 25 --order 2 --chrome /absolute/chrome-headless-shell --playwright /absolute/node_modules/playwright --output /tmp/new-reuse1
```

Repeat reuse then fresh with new output directories. Verify exact case and step counts and browser/context lifecycle. An earlier 100-case reuse result was observed, but raw evidence was lost when the cloud host reset; it is excluded rather than presented as a durable comparison.

Wisphelm: [native reuse experiment, source, limitations and measurements](https://github.com/TechBuiltBySharan/ghostrun/blob/experiment/wisphelm-context-reuse/experiments/wisphelm-blood/REUSE-PROOF.md). This is an additive branch experiment, not published or selected by current GhostRun. A full CLI integration with a fail-closed reusable session lifecycle and fresh contexts remains a separate gate.
