# Complex registration/order comparison — 2026-12-30

This second experiment intentionally moved beyond the seven-step proof. The same synthetic SPA exercises blank/invalid email validation, corrected attendee details, a field that appears after a delay and remains temporarily read-only, quantity increments and decrement, price calculation, review, delayed enabled confirmation, one receipt, and final title/URL/visible-element assertions. Each actual mixed suite runs an API case (GET, status, typed JSON), the 24-step browser case, and another independent API case: 30 actions. No external sites or personal data.

## Baseline exposed a real correctness failure

The previous Wisphelm v0.0.3 integration failed step 9 when the access field was not ready, whereas both Playwright integrations passed 24/24. The Wisphelm failure correctly skipped later browser steps, captured PNG evidence, failed the suite and preserved the independent final API. The intentional wrong-price test also failed early on old Wisphelm, so it was not successful evidence of the price assertion. See `complex-baseline-v003.json`; its durations were collected during overlapping development checks and **are not comparable speed measurements**.

Wisphelm v0.0.4 adds bounded readiness polling before dispatching click/fill, including visible/enabled/read-only and stable unobscured click positions. It does not replay a completed action. The same untouched fixture passes all 24 steps including the delayed control, quantity, price and single receipt. Both drivers correctly fail wrong price (#15), redirect (#1), missing button (#18), disabled review (#16) and skip subsequent browser actions. Four concurrent fresh native browsers passed with distinct synthetic attendees and a single receipt each; owned groups and debugging ports closed. Blood v0.0.11 also passed two concurrent same-project mixed suites and actual complex MCP execution. This remains a local trusted-fixture-only experimental driver, not proof of hostile-page isolation, full Playwright actionability or frontend coverage.

## Controlled four-way timings after the fix

| Runner + driver | Median (4 timed runs) | Range | Single wrong-price run |
|---|---:|---:|---:|
| Regular + Playwright | 5,799.4 ms | 5,044.5–6,461.6 ms | 7,380.6 ms |
| Regular + Wisphelm | 3,997.8 ms | 3,768.4–4,521.0 ms | 6,130.9 ms |
| Blood + Playwright | 6,452.7 ms | 5,264.7–7,376.3 ms | 7,969.9 ms |
| Blood + Wisphelm | 3,211.8 ms | 3,030.2–3,704.5 ms | 5,000.7 ms |

All 16 timed suites, four warmups and four deliberate failure tests had the expected actual HTTP sequence, case status, all individual step statuses, persisted JSON/JUnit and valid negative PNGs. The native combination had ~45% lower median elapsed time (1.81× throughput on this serial fixture) than regular/Playwright. The performance gap narrowed versus the simpler fixture because the app imposes real waits and the native driver now enforces readiness. Four samples are indicative only; do not make broad speed/memory/production claims. No new memory sampling was performed here.

Same method as the previous benchmark: isolated project setup excluded, one warmup per combination, rotating order, sequential full CLI process with fresh browser, one local fixture, sandboxed Chrome for Testing 159.0.8154.112, viewport 800×600, Playwright 1.61.1, Node 22.24.0. The four timed runs per combination were not concurrent with any local developer tests. No force clearing OS caches. Full CLI wall time includes browser launch/exit, reports, and persistence; the runners' internal case clocks are not interchangeable. Raw samples, timings and individual statuses: `complex-benchmark-results.json`. Inputs are pinned to regular experimental `1888ac28d87a58bd23466c8a0eeb46801a0146c5`, Blood v0.0.11 `4a272ac0f6198600ac483a87fa486c7caf8c9329`, Wisphelm v0.0.4 `1e2e88eb08fab282e7a67a47487fe7d18f6fdbc9`.

```sh
python3 complex_benchmark.py --node /absolute/node --ts-cli /absolute/regular/ghostrun.js \
 --blood /absolute/ghostrun-blood --bridge /absolute/ghostrun-blood/browser/bridge.mjs \
 --wisp /absolute/wisphelm-v0.0.4 --chrome /absolute/chrome-headless-shell \
 --rounds 4 --output /tmp/new-private-complex-benchmark-directory
```

Use the exact built source revisions and checksum-pinned Chromium described by the branch CI. This documentation does not modify default drivers or releases.
