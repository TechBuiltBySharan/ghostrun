# Four-way 100-case throughput experiment — 2026-12-30

One actual sequential 100-case named suite per runner/driver combination, using the same seven-step synthetic form fixture, exact pinned Chromium, and fresh browser per case.

| Runner / driver | Passing cases | Passing UI steps | Full CLI wall time | Cases/sec |
|---|---:|---:|---:|---:|
| Regular + Playwright | 100/100 | 700 | 227.204 s | 0.440 |
| Regular + Wisphelm | 100/100 | 700 | 149.258 s | 0.670 |
| Blood + Playwright | 100/100 | 700 | 389.538 s | 0.257 |
| Blood + Wisphelm | 100/100 | 700 | 148.699 s | 0.672 |

All **400 measured browser cases**, **2,800 UI steps**, 400 actual loopback page GETs and 400 JUnit testcases passed; no failures or skipped steps. Both Wisphelm paths additionally verified 100 distinct private profile directories each. Four separate 10-case preflights (40 UI cases, 280 steps) also passed but are excluded from this table. Raw sanitized trial/case/step records, JUnit hashes, HTTP counts, source and built binary hashes, and load averages are in [batch-results.json](batch-results.json).

## What these results mean

For this workload Blood/Wisphelm used 34.6% less elapsed time than regular/Playwright (about 1.53x throughput). Regular/Wisphelm was almost tied with Blood/Wisphelm (difference <1%). Driver choice and fresh browser lifecycle dominated; the result does **not** prove that the Blood language alone makes tests faster. Blood/Playwright was slower on this run. The cases are distinct synthetic names/values but share a single small HTML form and action shape, not 100 different production websites. The regular runner retains broader DB/report behavior, while the native experimental runner has narrower capabilities.

Only one measured batch per combination was run, in order regular/Playwright → Blood/Wisphelm → regular/Wisphelm → Blood/Playwright on the same cloud host. Builds and other local test jobs were finished before any preflight/timing; there were no parallel benchmark cases. Host load naturally varied, especially before the last path; order effects and external load are not controlled. Therefore small differences are not significant and these times are not general throughput guarantees. No reused-browser/pool comparison and no memory instrumentation were performed for this batch. Browser reuse, complex multi-page apps, real authorized staging, cross-platform behavior and larger repeated trials are future gates.

## Method and reproduction

- Linux x86_64, 9 logical CPUs reported, Node v22.24.0, Blood runner 0.0.11, Wisphelm 0.0.4, Playwright 1.61.1, Google Chrome for Testing 159.0.8154.112, 800×600, scale 1, browser sandbox enabled. No AI, credentials, paid services or production targets.
- Exact regular comparison implementation `1888ac28d87a58bd23466c8a0eeb46801a0146c5` (checkout `f1656b59f6da2d3d4f5290d3533472c4dcf505e9` changes only evidence docs), Blood `4a272ac0f6198600ac483a87fa486c7caf8c9329`, Wisphelm `1e2e88eb08fab282e7a67a47487fe7d18f6fdbc9`. Compiler and browser archive checksums are in the respective branch CI. Same verified Chrome executable supplied explicitly to all paths.
- Separate new synthetic project per combination. Generate 100 uniquely named flows and IDs, each actual navigate, fill unique value, click, visible-text assertion, title assertion, URL assertion, element assertion. Seed regular project using its actual DatabaseManager; native project uses actual mixed-suite creation. Setup, report verification and unmeasured preflights excluded.
- Measure only the wall time from actual user-facing `suite:run` process start to exit (including browser start/exit and persisted reporting). Validate exact ordered cases, per-step action/status sequence, correct JSON evidence and JUnit count/names, 100 real page hits, and retained private Wisphelm profile roots. The actual user-facing CLI executes every case. No disk cache clearing or system modification.
- Use a disposable checkout of the documented regular source with its locked npm dependencies and compiled CLI, the two built native binaries, and an installed pinned Blood/Playwright bridge. The seed helper is [seed_batch.ts](seed_batch.ts) under this same documentation directory; the benchmark compiles it with the regular checkout's pinned esbuild (no seed process contributes to measured time).

```sh
python3 batch_benchmark.py \
  --node /absolute/node22 --ts-cli /absolute/regular/ghostrun.js \
  --blood /absolute/ghostrun-blood --bridge /absolute/browser/bridge.mjs \
  --wisp /absolute/wisphelm-blood --chrome /absolute/chrome-headless-shell \
  --seed /absolute/regular/docs/benchmarks/ghostrun-four-way/seed_batch.ts \
  --output /tmp/new-private-batch-run
```

The script keeps temporary evidence, refuses existing output roots, does not download or publish anything, and aborts on any status/request/report mismatch. `--batch-size 25` is an optional interleaved chunk mode for future tests; the numbers above are from the default single 100-case suite. Never use this synthetic benchmark as production authorization or a broad language performance claim.
