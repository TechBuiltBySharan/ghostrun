# Browser driver decision (2026-12-30)

Keep Playwright as the first production candidate, rather than developing a browser protocol implementation in Blood. Blood is still pre-alpha; no mature Blood-native browser automation library was found in this search. The current adapter has already run a real Chromium fixture in experiment CI. It is not a complete cross-browser product yet.

| Option | What it offers | Decision |
| --- | --- | --- |
| [Playwright](https://playwright.dev/docs/browsers) | Chromium, Firefox, WebKit; managed browser distribution. | Retain as default; verify Firefox and WebKit before claiming support. |
| [Puppeteer](https://github.com/puppeteer/puppeteer) | Chrome/Firefox through CDP or BiDi; JavaScript. | Still needs a JS runtime and does not provide WebKit; no immediate benefit. |
| [chromedp](https://github.com/chromedp/chromedp) | Go client for Chromium CDP; no Node/Selenium/WebDriver required. | Strong candidate for a standalone native companion if avoiding Node matters; Chromium only. |
| [Rod](https://github.com/go-rod/rod) | Go CDP driver with high-level browser controls. | Another Chromium-only native companion candidate. |
| [WebdriverIO](https://github.com/webdriverio/webdriverio) | WebDriver/BiDi ecosystem and integrations. | Consider for device automation later; no current need to replace Playwright. |

The Blood runner should own validation, deterministic steps, scheduling, suite outcome and evidence. A trusted adapter should own browser launch, interaction and capture. Keep normalized plan and result validation driver-independent, and version that contract before offering additional adapters. Do not accept arbitrary executable URLs or auto-discover untrusted drivers. A candidate must pass the same exact UI/negative/timeout/isolation/evidence fixtures as the default. Compare cold start, warm browser multi-case runs and peak memory, not a native API probe against a full browser test. No claim of faster operation without equivalent measured browser workloads. Node-free does not mean browser-free: a real browser remains necessary.
