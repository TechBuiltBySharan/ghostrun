# GhostRun Blood product readiness

Track [issue #61](https://github.com/TechBuiltBySharan/ghostrun/issues/61). Keep this independent experiment separate from existing GhostRun alpha.18. The objective is a fast, reliable local QA tool and a compatible route for users to adopt it. Do not publish or replace the existing CLI until evidence supports the change.

| Stage | Deliverable | Go/no-go gate |
| --- | --- | --- |
| 0.0.1 | Native API proof | Real passing/wrong/empty JUnit; clean CI. Done. |
| 0.0.2 | Ordered multiple requests and typed assertions | Fail-fast with skipped-step evidence; same pass/fail result on alpha.18 fixture. Done. |
| 0.0.3 | Local project CLI, named repeatable suites, private run history | Existing config/evidence never overwritten, same run readable after exit, concurrent IDs distinct; incomplete history never green. Done. |
| 0.0.5 | Broader local API methods | GET/POST/PUT/PATCH, shallow typed JSON and fixed content negotiation; synthetic echo fixture, preflight constraints and fail-fast. |
| 0.0.6 | Typed extraction and reuse | Unique per-case scalar capture after assertion, same-origin body bindings and typed equality, preflight and expanded-size limits. |
| Next | Explicit profiles and safer transport | Verify profiles with synthetic fixtures; no credentials or production traffic on unaudited Blood TLS. HTTPS via vetted transport only. |
| 0.0.4 | Browser adapter first slice | Reuse Playwright with explicit local fixture, navigate/click/fill/assert, browser failure and screenshot evidence, browser absent/timeout fails; no auto-heal in CI. |
| 0.0.7 | Mixed named suites | Typed API/browser cases, repeatable one-report suite, stable screenshot indexing, legacy compatibility and failed independent case aggregation. |
| 0.0.10 | Wisphelm optional driver | Actual mixed named suite + fixed MCP startup with same pinned sandboxed Chromium on both browser paths, strict normalized 0.0.3 contract and evidence; Playwright remains default. |
| 0.0.11 | Bounded complex actionability verification | Explicit 0.0.4 driver; 24-step mixed registration success with delayed controls, wrong price, unavailable/disabled control failure, concurrent private profiles and MCP; retain legacy/default options. |
| Next | Wider browser parity | Compare larger real equivalent workloads, cross-browser/device portability and installed driver provisioning. |
| 0.0.8 | Deterministic process/MCP integration | Fixed project, registered suite tools and verified run summary; native legacy MCP stdio, actual passing/failing/empty fixture and official SDK test; no model. |
| Next | Integrations and protocol maturity | Paperclip in actual installation, modern MCP lifecycle and cancellation; no paid API usage required for deterministic checks. |
| 0.0.9 | Local package and installed-consumer gate | Deterministic archive from same build, integrity and safe install, true fresh PATH-only pass/fail/empty with evidence; pinned Linux x86-64 and experimental ARM64 CI; no browser claim on ARM64. |
| Release candidate | Installable product | Clean Linux, Windows and macOS runs; reliable installation, documented constraints, package integrity and security audit; measure comparable features and persistent work. |
| Release | Approve separately | No stable/npm/GitHub release until explicit owner decision after tested release candidate. |

Use pinned toolchain and packages, branch-only CI, synthetic fixtures, and fail-closed behavior. Every milestone should include CLI entry-point tests and a recorded limitations list. An invalid or interrupted test may never be counted as a pass. No production secrets, paid tooling, deletion/reset/force pushes. Keep branch-only binaries experimental; do not claim production readiness, language safety, or fixed speed multipliers.
