# Multi-step experiment — 2026-12-30

Same environment and toolchain as [the initial benchmark](BENCHMARK.md): Debian 13 x86-64, Blood 0.0.26/Clang 19.1.7, installed npm `ghostrun-cli@2.0.0-alpha.18` on Node 22.24.0. The binary now executes a flow with two HTTP GETs and five assertions (status, body text, status range, JSON path equality and existence), recording per-node evidence and skipping later nodes after failure.

## Correctness

- Three Blood unit tests passed; type check, lint (zero findings), and native build succeeded.
- Actual native executable and independent published alpha.18 reproduced the single passing, deliberate failure, and empty-suite outcomes. Both also passed the seven-step fixture and intentionally failed the early body assertion without requesting the second endpoint. Counts, JUnit reports and request ordering were checked. Native-specific stricter input/type rules are tested separately: malformed and ambiguous JSON, invalid graphs, unsupported paths/actions, invalid ranges, templates, timeout, report overwrite refusal and report I/O error.
- Native step evidence shows 7/7 passed in the good case; the failing case records 2 passed, 1 failed, 4 skipped. The next independent flow still runs after failure.

## Cold process timing

| Workload | Blood 0.0.2 median | alpha.18 median |
| --- | ---: | ---: |
| One GET + status assertion | 7.04 ms | 1309.54 ms |
| Two GETs + five assertions | 8.32 ms | 1048.37 ms |
| Peak resident memory, one GET (KiB) | 8192 | 133004 |

12 fresh processes per timing case, alternate order, fixture and baseline initialized first. Median peak RSS from five separate child processes each on Linux. Wrapper/fork overhead may impose a floor at small RSS. The native binary was 1,664,704 bytes; no Node runtime is needed for the prototype. It still depends on the host OS/runtime libraries.

Raw timings (ms), one GET:

- Blood: 11.70, 7.00, 7.03, 5.01, 9.71, 6.06, 7.04, 11.54, 9.93, 5.30, 5.11, 8.83
- alpha.18: 1110.52, 1301.87, 1291.51, 1494.83, 1317.20, 1443.57, 1492.30, 1570.54, 1206.39, 1206.33, 977.34, 1362.85

Raw timings (ms), seven steps:

- Blood: 8.59, 9.14, 7.64, 13.17, 7.00, 8.05, 12.77, 12.92, 10.05, 7.14, 7.61, 7.04
- alpha.18: 1110.66, 909.90, 1387.55, 1056.47, 1008.42, 1018.54, 1040.28, 803.29, 1162.08, 864.63, 1452.55, 1191.55

Peak RSS (KiB): Blood 8192, 8192, 8192, 8192, 7936; alpha.18 127756, 133384, 133116, 128060, 133004.

This is a narrow cold-process comparison, **not full feature equivalence or a language benchmark**. Alpha.18 also writes SQLite run state, manifests and other evidence and implements many more features; different observed medians across workload batches reflect environmental variance as well as work performed. The new runner emits JSON step evidence/JUnit but not equivalent storage. No conclusions about browser speed, real production flows, warmed throughput, or Windows/macOS compatibility. No real credentials/TLS or external traffic used.

Reproduce with `verify.py --baseline` per README. For the next fair evaluation add persistent run evidence and higher-volume tests, then bridge browser automation without replacing Playwright or exposing secrets to an unaudited transport.
