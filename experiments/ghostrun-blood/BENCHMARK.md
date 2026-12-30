# Initial loopback QA experiment — 2026-12-30

## What was actually measured

- Same Linux x86-64 cloud computer (Debian 13, AMD EPYC 7763), same synthetic HTTP server and GET/status assertion. No external network requests during tests. Blood 0.0.26 (official x86_64 release SHA-256 `48d8559540831112ae35d5699db990eec5176566eee8e3ac29505fd34e62c1e6`), Clang 19.1.7. Baseline installed from npm: `ghostrun-cli@2.0.0-alpha.18`, Node 22.24.0.
- Three direct equivalence checks (pass, incorrect assertion, empty suite): both exited 0/1/1 with corresponding JSON counts and valid matching JUnit test/failure counts. Native fixture checks also exercised 404, redirect without following, malformed/duplicate-key input, unsupported actions/headers, timeout, stale-report refusal, and report I/O error.
- Each timing is a fresh process from launch until exit including its JUnit output, with order alternated and initial correctness cases run first. Two independent batches of 12 runs each. RSS is Linux `ru_maxrss` for each directly launched child in a fresh Python wrapper; five samples per implementation, separate from timing. For very small programs, the wrapper/fork runtime may impose a measurement floor.

| Measure | Blood prototype | Published alpha.18 |
| --- | ---: | ---: |
| Batch 1 median, ms | 4.88 | 1031.79 |
| Batch 2 median, ms | 4.28 | 935.90 |
| Median peak RSS, KiB (batch 2) | 8192 | 127940 |

Timing samples (ms), batch 1:

- Blood: 5.53, 3.70, 2.73, 8.91, 7.92, 4.10, 4.74, 5.30, 8.11, 3.79, 2.97, 5.01
- Alpha.18: 1260.80, 1117.85, 1024.62, 1064.37, 1037.08, 935.14, 1026.50, 1090.73, 821.09, 797.97, 1113.67, 878.94

Timing samples (ms), batch 2:

- Blood: 4.70, 6.04, 2.61, 4.82, 8.87, 3.85, 2.31, 2.54, 3.47, 9.64, 7.08, 3.65
- Alpha.18: 951.11, 1136.85, 900.20, 691.55, 676.87, 889.91, 1054.47, 748.55, 956.57, 983.91, 920.68, 1071.02

Peak RSS samples (KiB): Blood 8192, 8192, 8192, 8192, 8192; alpha.18 133756, 127792, 127920, 133280, 127940.

## Interpretation

This is a promising *end-to-end cold process* result for a tiny, narrow proof. It is **not** evidence that Blood is a fixed multiple faster than Node or that this implementation can replace GhostRun. The existing product opens SQLite, writes run manifests and includes a much wider execution engine; the prototype does not. The benchmark doesn't measure browser flows, warmed long-lived execution, real workload throughput, Windows/macOS behavior, or production reliability. Alpha.18 remains the working baseline. No real credentials, TLS or production traffic were involved.

Reproduce with the optional `--baseline` invocation documented in [README](README.md). Next meaningful comparison: more API action types and a representative multi-step graph, with identical reporting and persistence behavior, then a higher-volume suite and Windows/macOS CI. Do not generalize the first result into a marketing claim.
