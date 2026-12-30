# GhostRun four-way driver/runner comparison — 2026-12-30

This is an experimental Linux x86_64 comparison, not a production performance claim. All four combinations ran the **actual user-facing GhostRun CLI**, not a direct driver-only microbenchmark. The regular runner is the opt-in source-built branch based on 2.0.0-alpha.18; Blood is v0.0.10 and Wisphelm is v0.0.3. No master, npm or release changes. Playwright remains the default.

## Results

| Runner / driver | 8-run median | Minimum–maximum | Wrong assertion (single run) |
|---|---:|---:|---:|
| Regular TS / Playwright | 1,976.5 ms | 1,748.6–2,859.7 ms | 5,690.9 ms |
| Regular TS / Wisphelm | 1,659.7 ms | 1,284.8–1,905.4 ms | 5,553.2 ms |
| Blood / Playwright | 2,309.0 ms | 1,857.2–2,705.0 ms | 6,181.0 ms |
| Blood / Wisphelm | 486.8 ms | 315.6–1,084.4 ms | 3,637.4 ms |

All 32 measured passing runs and four unmeasured warmups succeeded (13 ordered actions each: API GET plus status + typed JSON, seven browser form actions, second API GET plus status + typed JSON). The four deliberate failures returned exit 1, with three passed browser steps, one failed, three skipped, and the final API case still passing. Every run had exactly the expected API-first, page, API-last requests (optional favicon excluded), persisted JSON/JUnit, and correct case/step statuses; all four negative PNGs had valid signatures. Raw samples and per-case/per-step durations are in `benchmark-results.json`.

Blood/Wisphelm's median was about 4.06x as fast (75% lower elapsed time) as regular/Playwright **on this fixture**. Blood with Playwright was slower than regular/Playwright; the subprocess adapter and orchestration matter. Node and Blood retain different persistence/implementation costs, and Wisphelm's narrowly scoped direct input/action checks do not match Playwright's general actionability, browser coverage, or robustness. Neither language alone nor driver superiority can be inferred. No broad performance claim or release is justified until wider fixtures, real app authorization, platforms and security gates are verified.

## Method

- Same Linux x86_64 host, one local fixture server, same seven-step form, 800×600 viewport, Chromium 159.0.8154.112, sandbox enabled, Playwright 1.61.1, Node 22.24.0, no AI/API providers or real data.
- Separate fresh disposable project per combination, setup/import excluded. One unmeasured warmup per combination; eight measured trials each, sequential and rotating order (no simultaneous local browser tests). Every invocation launches a fresh CLI and browser, but OS/browser disk caches are not forcibly cleared. Measured wall time is subprocess start to exit including request execution, browser launch/cleanup, evidence and report writes, not an isolated compiler or CPU microbenchmark.
- The per-step clocks belong to the individual runners; the subprocess wall clock is the comparative metric. With eight samples, nearest-rank p95 equals max and is not a strong tail estimate. Negative timings are single observations, not medians. Timings include natural host variability.
- Regular comparison source: `977b730dc047bdb1aa66c6742062f682f0bbdec0`; Blood: `bca8107e8adff77bb84eb3dc6ab51e78e4db8d7e`; Wisphelm: `9c3e7b4e17abb102a7b59ef78c348bef1406a13f`. Build exact revisions per their experiment READMEs. The regular source is built with `npm run build:bin` (do not use stale committed JS). The original official Chrome archive and compiler checksums are documented by each branch's CI.

```sh
python3 benchmark.py --node /absolute/node --ts-cli /absolute/regular/ghostrun.js \
  --blood /absolute/ghostrun-blood --bridge /absolute/ghostrun-blood/browser/bridge.mjs \
  --wisp /absolute/wisphelm-blood --chrome /absolute/chrome-headless-shell \
  --rounds 8 --output /tmp/new-private-benchmark-directory
```

The harness intentionally preserves disposable evidence, does not download or publish anything, and rejects failures/status/report/request mismatches. The measured results were independently checked for all individual step statuses and negative PNG signatures before exporting. CLI results contain synthetic fixture-only data. A sampled process-tree memory pass, if present, is separately instrumented and is not part of the wall-clock results above.

## Separate sampled-memory check (four measured runs per combination)

| Runner / driver | Median sampled peak process-tree PSS | Range |
|---|---:|---:|
| Regular / Playwright | 333.0 MiB | 329.65–333.42 MiB |
| Regular / Wisphelm | 310.4 MiB | 308.78–311.54 MiB |
| Blood / Playwright | 324.5 MiB | 323.19–328.46 MiB |
| Blood / Wisphelm | 167.7 MiB | 162.81–169.81 MiB |

All 20 instrumented passing runs (four warmups + 16 measured) passed all 13 steps. During a distinct instrumented pass, psutil 7.2.2 sampled the proportional set size (PSS) of the runner and observed live descendants including Chromium, approximately every 50 ms; known descendants were followed until exit. PSS apportions shared memory rather than summing duplicate RSS. Sampling is approximate, can miss short-lived processes or transient peaks, and can perturb timings; the memory pass's wall times are not used for the speed ranking. Background/system memory is excluded. See `memory-results.json` for raw samples and `benchmark_memory.py` for the separate harness (requires psutil). Blood/Wisphelm used about half the sampled peak process-tree memory of regular/Playwright on this workload; this is not a general RAM guarantee.
