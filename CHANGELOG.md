# Changelog

All notable changes to GhostRun are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

---

## [Unreleased]

## [2.0.0-alpha.23] — release candidate

### Staging QA fixes
- Fix direct login flow execution with an OTP-bypass profile; use an explicit authenticated URL readiness check after the final login action (G23-01, G23-18).
- Preserve HTTP redirect following by default; opt in to `redirect: "manual"` to verify 302 and Location. Honor inclusive `status:range` strings (e.g. `"401-403"`), retaining numeric min/max (G23-02–06).
- Keep downloaded XLSX bytes in memory for bounded `assert:xlsx` checks. `assert:csv` reports a clear format error for XLSX; XLSX cell mismatches identify row/column rather than values (G23-07–09).
- Explicit teardown nodes run after either success or failure without converting a failed test to a pass (G23-10, G23-11).
- Bound `assert:visible` by the step timeout and poll promptly for transient visible messages (G23-12, G23-20).
- Add per-entry suite profiles and portable suite export/import; explicit `--login-once` reuses in-memory authenticated state across same-profile/account flows with fresh contexts (G23-13, G23-14, G23-17).
- Add trusted-project screenshot masked selectors and fail-closed visual evidence retention; add a non-executing `--dry-run` plan that lists skipped steps and does not produce a test PASS (G23-15, G23-16).
- Add optional pluggable test inbox OTP retrieval into a redacted in-memory variable (G23-19); no real mailbox access by default.

### Release gate
- Add G23-01 through G23-21 to the installed-package gate. Both Node 22.14 and 24 must pass all new checks and the complete original A–G suite. Installed package docs must carry the candidate version. Do not publish before green gate evidence.

## [2.0.0-alpha.22] — 2026-12-30

### Fixed
- Poll trusted page conditions from Node using CSP-compatible evaluation. Errors distinguish expression failure or CSP blocking from a genuine timeout (A5).
- Await a returned page-eval Promise within the step's timeout (A4). Added built-in download capture and exact CSV assertions to avoid arbitrary page scripts or incidental screenshot delays (A2/A3).
- Mask screenshot evidence instead of omitting every email-bearing flow. Secret-bearing traces and videos remain suppressed; evidence that cannot be safely redacted is masked conservatively (A/D3).
- Unknown execution flags fail with exit code 2. Deterministic execution never auto-applies repairs, and model calls require explicit `--ai` opt-in; `--no-ai` overrides it (B6/C2/F4).

### Release gate
- `npm run qa:release` builds/installs the real tarball in a fresh consumer and checks strict CSP, repeated CSV success/failure, browser failure paths, CLI/MCP, redaction, dashboard and MySQL TLS on pinned Chromium. Node 22.14 and 24 must both pass, with Markdown and JUnit evidence. Release CI publishes the exact tested Node 24 tarball, not a rebuilt candidate.

## [2.0.0-alpha.21] — 2026-12-30

- Add trusted `wait:condition` with a bounded timeout for asynchronous page results. Return a Promise from `eval` to await its completion; never use screenshot capture as a synchronization mechanism.
- Preserve a safe first-difference index when a comparison error contains two distinct email operands, without revealing either address.
- Add `--no-screenshots` for deterministic screenshot-free browser runs; sensitive flows still suppress visuals automatically.
- Ambiguous flow names in `run` now exit 2 (configuration error).

## [2.0.0-alpha.20] — 2026-12-30

### Changed

- Resolve initial flow variables from `--var`, profile variables, `.ghostrun.env`, then process environment (highest to lowest priority); unresolved placeholders fail the flow instead of silently continuing.
- Reimport matching flows in place, retaining the existing identity/version; `--as-new` makes a deliberate separate import explicit, and duplicate names are errors rather than ambiguous matches.
- Distinguish test failure (exit 1) from invalid configuration, unknown command, missing explicit profile or unsupported Node runtime below 22.14.0 (exit 2).

### Fixed

- Clarify migration for page scripts: `eval` requires explicit trusted-project `policies.allowPageScripts=true`, even outside CI. Global opt-in does not authorize scripts in a project.
- MCP `list_suites` now reads the same SQLite store as CLI suite:list; `run_suite` accepts the `suite` alias for `suiteName` or rejects invalid arguments. MCP serverInfo now reports the runtime package version.
- Unresolved step variables stop execution before typing. Secret-looking values are masked in persisted reports and logs; potentially sensitive visual artifacts are omitted rather than imperfectly pixel-masked.
- Reject unsupported Node before native imports; doctor exits 1 on required failures. JSON stdout remains a single document; JUnit hints go to stderr.
- Apply compatible audit-driven development dependency security updates and require a full npm audit in CI.

### Experimental

- Remote read-only MySQL staging checks now require explicit trusted-project opt-in, exact configured certificate DNS hostnames and verified TLS identity with a trusted CA (PEM file, Amazon RDS CA bundle, or default system trust). No plaintext fallback; default query timeout 5 seconds and session row limit 1,000. Check SHOW GRANTS FOR CURRENT_USER() and refuse any non-SELECT/USAGE grant with MYSQL_NOT_READ_ONLY. Require a separately provisioned SELECT-only staging account and a read-only session. Production is unsupported. Existing alpha.19 local synthetic fixture mode remains unchanged.

The alpha.20 prerelease was published; it is not a production-readiness certification.

## [2.0.0-alpha.19] — 2026-12-30

### Changed

- Require Node 22.14.0+ and Node-API 10; pin better-sqlite3 13.2.0 with bundled native SQLite 3.54.1 artifacts. Node 20 is unsupported.
- Verify fresh package installations and real CLI pass, fail, empty suite and repeated runs across supported operating systems.

### Fixed

- Harden the local dashboard with loopback binding, Host/Origin checks, request-token protections, output escaping, and a restrictive CSP. This is not a public dashboard or a multi-user authentication system.
- Explicit opt-in for project page scripts in CI.

### Experimental

- Add local synthetic MySQL read-only query and assertion checks with bound parameters, independently trusted fixture authentication key, and least-privilege reader. Remote application databases are not supported by this experiment.

## [2.0.0-alpha.18] — 2026-12-28

### Fixed

- Missing or empty suites and flows without executable actions fail closed instead of reporting a passing gate.
- Serial and parallel suites pass CI policy through to individual runs. CI prevents automatic repair application; `--no-ai` prevents model calls.
- Suite executions return structured JSON and a consolidated JUnit report with one testcase per flow. Invalid suite setup yields an explicit failed testcase.
- The MCP suite runner executes in CI/no-AI mode and returns the actual suite result.

## [2.0.0-alpha.17] — 2026-12-15

### Fixed

- Failed CLI flows now write JUnit reports before exiting non-zero. Both passing and failing flows honor an explicit JUnit output path.
- Browser E2E tests use a local fixture instead of relying on third-party websites in CI.

### Changed

- Updated the MCP SDK and patched runtime dependencies.

## [2.0.0-alpha.16] — 2026-07-22

### Added

- **`ghostrun flow:dedupe [--apply] [--json]`** — cleans up flows duplicated by the `findFlowByName` sync bug fixed in 2.0.0-alpha.15. Groups flows by exact name + normalized graph content (not name alone, since two flows can legitimately share a name with different content), keeps the copy with the most run history (ties broken by oldest), and reports what would be removed. Dry-run by default; `--apply` deletes the extras, which also removes their `.flow.json` files via the existing delete sync hook.

## [2.0.0-alpha.15] — 2026-07-22

### Fixed

- **`DatabaseManager.findFlowByName` silently duplicated flows on every single command invocation once two flow names overlapped as substrings** — it matched names with `LIKE '%name%'` and returned `null` ("not found") whenever more than one row matched. `syncFlowsFromDisk` (run at startup by every command, including read-only ones like `flow:list`) treats a `null` lookup as "this flow doesn't exist yet" and imports a new copy — so once e.g. "Auth Guard" and "User Plan Auth Guard" both existed, every command run re-imported both as fresh duplicates, doubling the flow count each time (1 → 2 → 4 → 8 → ...) with zero user action. `findFlowByName` now prefers an exact case-insensitive match among the substring hits before giving up as ambiguous, which both stops new duplicates and makes existing installs self-heal (further syncs converge on the one exact-match row instead of minting more). Note: rows already duplicated by this bug on an affected install are not retroactively removed — they'll need manual `flow:delete`.

## [2.0.0-alpha.14] — 2026-07-22

### Fixed

- **Ollama generation calls hardcoded a 30s/15s/90s timeout with no override** — CPU-only inference (no dedicated GPU) reliably exceeded these on every model tested, so `author create`, self-heal repair, and `code:scan` failed silently even on the smallest reasonable models. All three now honor `GHOSTRUN_OLLAMA_TIMEOUT_MS`, and failures surface the actual cause (timeout, connection refused, HTTP error, empty response, missing `ANTHROPIC_API_KEY`) instead of a generic `"AI failed to generate flow."`.
- **`.ghostrun/ai/sessions` was never created by `ensureProjectDirs`** — the first successful AI call in a fresh project threw `ENOENT` trying to record it. Previously masked because the hardcoded Ollama timeout above almost always fired first, so this path was rarely reached. Added the missing directory to project scaffolding.
- **`api:learn`'s interactive builder hung forever on piped/redirected stdin** (`ghostrun api:learn < answers.txt`) — `askQuestion()` used `rl.question()` per prompt, which only ever captures one line at a time; a non-TTY pipe drains into `'line'` events immediately, so every answer after the first was silently dropped and the next prompt hung. `askQuestion()` now shares one readline interface with a queued line reader, so no answer is lost regardless of how fast the input arrives.
- **`ghostrun learn <url> <name>` dropped the URL and used `<name>` for both fields** — the positional-argument filter excluded index 0 whenever `--cdp` wasn't passed, because the "skip the value after `--cdp`" check computed `cdpIdx + 1 === 0` when `--cdp` was absent (`cdpIdx === -1`). Fixed to only apply that exclusion when `--cdp` is actually present.
- **`ghostrun learn` left an empty, permanent flow behind if recording crashed partway through** (e.g. `page.goto` failing on a malformed URL) — the flow row is created before the browser session starts, but nothing cleaned it up on a thrown error, only on the graceful "no actions captured" exit. Wrapped the recording session in `try/catch` so a crash deletes the just-created flow before the error propagates.

## [2.0.0-alpha.13] — 2026-07-21

### Fixed

- **`sanitizePII()` was applied to the value typed into the real page, not just the copy that gets logged/stored/sent to AI** — any `fill`/`type` step whose value looked like an email, phone number, card number, API key, JWT, password, or SSN (per the PII regexes) had the literal placeholder token (`[EMAIL]`, `[PHONE]`, etc.) typed into the browser instead of the real value. This broke every login flow that fills an email field, including profile-injected `form`/`otp-bypass` auth (`resolveProfileAuth` runs the login flow through the same `fill`/`type` executor via `{{PROFILE_AUTH_USERNAME}}`, so it hit the identical bug through a second entry point). Removed the sanitize wrapping from the two call sites that feed `page.fill()`/`page.type()` directly; every other `sanitizePII()` call site (saved run data, response logging, AI-analysis prompts, the human-readable terminal log, and the CDP recorder's captured-action log) was already correct and is unchanged.
- **`doctor` never checked whether the Playwright Chromium browser binary was actually installed** — only `runInit` (the setup wizard) verified this; `doctor` had no Chromium check at all, so `run` could fail on its first real flow (`Executable doesn't exist...`) with no earlier warning from the one command whose entire job is to catch exactly this. Added a `Playwright Chromium browser` check to `doctor` using `chromium.executablePath()` + `fs.existsSync()` — fast and precise, no subprocess needed.
- **A leftover `ghostrun flow:schedule <id> "<cron>"` suggestion** in the empty-schedule-list message pointed at a command that's been rejected as legacy since alpha.12 — missed in that pass. Now suggests `ghostrun monitor schedule add <id> "<cron>"`.

## [2.0.0-alpha.12] — 2026-07-21

### Added

- **`ghostrun learn --cdp <endpoint>`** — attach to an already-running browser over the Chrome DevTools Protocol instead of always launching a new one. Lets an AI agent (or anything else already driving a browser) hand that same session to GhostRun for recording, using the current tab and current URL if none is given. Never closes the attached browser when the recording session ends.

### Fixed

- **`ghostrun learn <url>`** — the command README/REFERENCE.md/in-app help have always documented as the primary way to record a flow was actually being rejected as a "removed legacy command," pointing users at `ghostrun author record <url>` instead. Restored as a real top-level command.
- **`ghostrun author create` generating flows with unresolvable `{{baseUrl}}` navigations** — the AI prompt instructs the model to use `{{baseUrl}}` in generated step URLs, but the runtime only ever populated `__baseUrl` and `BASE_URL` in the variable table, never a bare `baseUrl`. Any model that faithfully followed the prompt produced a flow that failed at `run` time with `page.goto: Cannot navigate to invalid URL` — deterministically, not as an artifact of model size. Added `baseUrl` as a resolved alias everywhere `__baseUrl` is set, and added URL validation at flow-creation time so a malformed or unresolved step URL now fails fast with a clear message instead of saving a broken flow.
- **`flow:list`, `flow:fix`, `suite:run`, `baseline:set`, `baseline:show`, `baseline:clear`** — all five had real, working handlers in the command switch, but were *also* listed in the legacy-command rejection map, which runs first and made the working handlers unreachable. `flow:list` was mapped to itself, so the rejection told the user to run the exact command that had just been rejected. Removed all five from the rejection map.
- **Stale colon-syntax documentation** — `profile:*`, `run:*` (→ `report *`), `ai:*`, `flow:schedule`, `schedule:*`, and bare `create` are genuinely-deprecated commands with real space-syntax replacements, but REFERENCE.md, AGENTS.md, the in-app `--help` screen, several runtime warning/suggestion messages, and the `chat` AI assistant's system prompt (which even referenced a `flow:create` command that never existed) all still showed the old rejected syntax. Updated every occurrence to the working syntax.
- **`--help`/`-h` on any subcommand** (e.g. `ghostrun code:scan --help`) was parsed as a positional argument instead of showing usage, producing confusing errors like `Directory not found: --help`. `--help`/`-h` anywhere in the arguments now shows the command reference.
- **Dashboard `report list` / `monitor schedule list` buttons** — the web dashboard's allowed-command list still advertised the old `run:list`/`schedule:list` trigger names without translating them to their current replacements, so clicking those buttons would fail with the same legacy-rejection error server-side. Added the missing translation, mirroring the existing `store:list` → `store list` handling.
- **`tests/e2e/api.test.ts` httpbin.org `/get` hang** — individual test-body fetches had no timeout bound, so a mid-run hang (distinct from the outright block/503 the upfront availability check already handled) ran out Vitest's 30s test timeout instead of being treated as the same class of third-party flake as everything else in that suite. All httpbin fetches now go through a 10s-bounded helper.

---

## [2.0.0-alpha.6] — 2026-06-01

### Fixed

- **Dependabot / supply chain** — removed stale `pnpm-lock.yaml` (source of 15+ false alerts), removed legacy `apps/` stubs with vulnerable `fastify`, dropped unused `uuid` from `@ghostrun/database` (uses `crypto.randomUUID`)
- Pinned `@modelcontextprotocol/sdk` to `^1.29.0`
- Added `.github/dependabot.yml` scoped to root npm package only

### Removed

- `pnpm-lock.yaml`, `pnpm-workspace.yaml` — project uses npm (`package-lock.json`) for CI and publish
- `apps/cli`, `apps/runtime` — unused monorepo stubs (main CLI is root `ghostrun.ts`)

### Changed

- Package version **2.0.0-alpha.6**

---

## [2.0.0-alpha.5] — 2026-06-01

### Fixed

- E2E Hacker News tests skip gracefully when datacenter IPs are blocked (`Sorry.` page)
- **0 npm audit vulnerabilities** — removed unused `electron` devDependency, applied Dependabot-aligned dependency updates

### Changed

- Package version **2.0.0-alpha.5**

---

## [2.0.0-alpha.3] — 2026-06-01

### Added

- **`package.json` repository field** — links to GitHub for issues and contributions
- **`otp-bypass` auth strategy** — phone/WhatsApp OTP flows with staging test code via env var (`STAGING_TEST_OTP`, default `000000`)
- **`db:query` / `db:assert` flow actions** — Postgres queries and SQL assertions for RLS / multi-tenant verification (requires `profile.services.postgres` + `pg` package)
- **`webhook:assert`** — assert JSON payload fields on captured webhooks
- **`assert:webhook-signature`** — verify HMAC webhook signatures (Razorpay, Meta, custom headers)
- **OTP profile template** — `templates/ghostrun-profile-staging-otp-example.json`
- **Explore in quick-start docs** — `ghostrun explore <url>` surfaced in README and getting-started
- **Multi-account profiles** — superadmin, admin, manager, guest with email + password per role; `--account` / `GHOSTRUN_ACCOUNT`

### Changed

- Package version **2.0.0-alpha.3**
- **Mailpit is optional** — staging profiles no longer auto-enable Service Bridge; setup funnel prompts for QA credentials first
- `doctor` / `services doctor` skip Mailpit unless `profile.services.email` is configured
- `webhook:wait` stores capture headers in `{var}Headers` for signature verification
- Documentation updated across README, AGENTS.md, REFERENCE.md for new auth and actions

---

## [2.0.0-alpha.2] — 2026-06-01

### Added

- **Per-repo project scope** — flows, runs, screenshots, and SQLite DB live under `.ghostrun/` in each repo (`.ghostrun/data/ghostrun.db`)
- **Flow file sync** — flows dual-write to `.ghostrun/flows/**/*.flow.json` for git-friendly review and `ghostrun sync flows`
- **`ghostrun migrate project-scope`** — copy flows from legacy `~/.ghostrun/data/ghostrun.db` into the current project
- **Service Bridge** — Mailpit email (`email:wait`, `email:extract-link`, `email:click-link`, `email:extract-otp`), local webhook catcher (`webhook:wait`), optional SQL fixtures (`services:seed`)
- **`ghostrun services`** — `list`, `doctor`, `inbox`, `hooks`, `hook --daemon`, `up`, `seed`
- **Dev stack template** — `.ghostrun/services/dev.compose.yml` (Mailpit, Redis, Postgres)
- **Staging profile template** — `services` block with Mailpit + webhook + Postgres fixtures
- **MCP server** — resolves project-scoped DB from cwd

### Changed

- Setup funnel creates staging profile with Service Bridge defaults and dev compose template
- Home menu adds **Service Bridge** submenu; `doctor` checks project DB + services
- Package version **2.0.0-alpha.2**

---

## [2.0.0-alpha.1] — 2026-06-01

### Added

- **GitHub Issues integration** — `ghostrun report publish --create-issues` creates issues via GitHub REST API (`GITHUB_TOKEN` / `GH_TOKEN`) when `integrations.github.enabled` is set
- **Dedup** — open issues with the configured labels are searched for matching `ghostrun-run` / `ghostrun-flow` markers before creating a new issue
- **`failure.v1.json` → `integrations.githubIssue`** — issue URL written back to the publish bundle and run evidence copy after create or dedup match
- **`ghostrun integrations test github`** — verifies repo API access, not only token presence

### Changed

- Package version **2.0.0-alpha.1** (alpha track for Run Report v2 + integrations)

---

## [1.3.0] — 2026-06-01

### Added

- **Evidence Bundle v1**: every run writes `.ghostrun/runs/<id>/manifest.json`, `steps.jsonl`, `report.html`
- **failure.v1.json** on failed runs — canonical failure object for reports, CI, and future Linear/GitHub integrations
- **Report headline** — HTML reports show a one-line failure summary at the top
- **`ghostrun integrations list|test`** — scaffold for GitHub Issues and Linear config validation
- **`ghostrun ai status|usage|sessions`** — canonical AI subcommands
- **`ghostrun report list`** — list recent runs
- **`templates/ci/open-repair-pr.mjs`** — structured issue body from `failure.v1.json`
- Optional **`intent`** field on recorded flow nodes (Flow Contract v2 prep)
- [docs/reporting-standards.md](docs/reporting-standards.md) — world-class reporting spec for 2.0

### Changed

- **Legacy colon commands removed** — use `ghostrun repair list`, `profile list`, `report show`, `monitor schedule`, `author record`, etc.
- **`ghostrun report publish`** — publishes `manifest.json` + `failure.v1.json` (replaces `ghostrun-manifest.json`)
- **Loop guards enforced** — `maxRepairAttemptsPerRun` blocks excess repair proposals per run

### Removed

- Deprecated aliases: `repair:list`, `profile:*`, `run:*`, `schedule:*`, `flow:schedule`, `learn`, `create`, `ai:*` (colon form)

---

## [1.2.0] — 2026-06-01

### Added

- **Visual regression gate**: `ghostrun run --baseline --baseline-threshold 5` fails on pixel diff; creates visual repair proposals
- **Monitor command model**: `ghostrun monitor daemon`, `monitor schedule list/add/remove`
- **Scheduler daemon**: PID file at `.ghostrun/scheduler.pid` with `--daemon` flag
- **GitHub Check Run**: `templates/ci/publish-github-check.mjs` for CI status integration
- **Author benchmark**: `ghostrun benchmark author` + `scripts/author-benchmark.mjs`
- **Legacy deprecation warnings**: colon-style commands warn with v1.3.0 removal date
- [docs/monitoring.md](docs/monitoring.md) — production (GHA) vs local monitoring guide

### Changed

- Visual diff threshold configurable via `policies.visualDiffThresholdPercent` in project config
- GitHub Actions template publishes Check Run + reports on every run

---

## [1.1.1] — 2026-06-01

### Added

- `ghostrun audit` — scan profiles, flows, and env files for secret leaks before commit
- `npm run publish:check` + `prepublishOnly` gate — blocks npm publish if tarball contains secrets or forbidden paths
- `docs/security.md` — full security & privacy model for SaaS QA teams
- `templates/ci/post-pr-comment.mjs` — PR comment script (no secrets in comment body)
- `ghostrun init --yes` — non-interactive init for CI
- `.ghostrun/auth/secrets/` workspace with gitignore + README

### Changed

- README repositioned as a **local-first QA agent** with discoverability keywords
- GitHub Actions template: report publish, PR comments, pinned version
- Project `.gitignore` hardened for env files, auth state, and run artifacts

---

## [1.1.0] — 2026-06-01

### Added

**Product pillars**
- Repair proposals beyond selectors: assertion, wait, and URL/config failure proposals
- `ghostrun improve` analytics: failure rates, stale proposals, flaky flows, never-run flows, markdown reports
- Monitor notifications: `--notify-webhook`, `GHOSTRUN_SLACK_WEBHOOK`, `--notify-after`, per-profile metadata
- `ghostrun report publish` — bundle HTML, JUnit, screenshots, and manifest into `./test-results/`
- Canonical subcommands: `ghostrun repair`, `ghostrun report`, `ghostrun profile`, `ghostrun author create`

**Authoring**
- Context-rich AI flow generation using profile baseUrl, existing flows, and recent scrape selectors
- `ghostrun create` / `ghostrun author create` support `--profile`, `--base-url`, `--preview`, `--output json`

**MCP**
- `author_flow` tool — generate and save flows from natural language descriptions

**Profiles**
- Example local profile with form auth + staging bearer-token profile templates

**Tests**
- Unit tests for repair types, profile secret resolution, executor URL validation, and product feature helpers

### Changed

- Repair list/show/apply surfaces display repair type and value proposals
- Profile example templates aligned with supported auth strategies (`tokenSecret`, `loginFlow`)

### Fixed

- Monitor alerts now dispatch webhooks/Slack instead of terminal-only warnings
- AI flow preview mode no longer saves flows when `--preview --output json` is used

---

## [1.0.4] — 2026-05-31

### Added

- Initial release.

---

## [1.0.0] — 2026-04-14

### Added

**Core CLI**
- `ghostrun learn <url>` — record browser flows interactively with Playwright
- `ghostrun run <flow>` — replay flows, with `--output json` for machine-readable results
- `ghostrun run <flow> --report html` — generate a self-contained HTML run report
- `ghostrun list` — list all saved flows
- `ghostrun flow:import` / `ghostrun flow:export` — share flows as JSON files
- `ghostrun flow:rename <id> <new-name>` — rename a saved flow
- `ghostrun flow:clone <id>` — duplicate a flow with a new ID
- `ghostrun flow:from-curl "<curl command>"` — generate an API test flow from a curl command
- `ghostrun flow:from-spec <openapi.json|yaml>` — generate flows from an OpenAPI/Swagger spec
- `ghostrun env:set` / `ghostrun env:list` — manage named environment profiles (staging, prod, etc.)

**API Testing**
- `http:request` action — supports GET, POST, PUT, PATCH, DELETE with headers and body
- `assert:response` action — assert status codes, JSON body values, response time
- `extract:json` action — pull values from responses into variables for downstream steps
- `set:variable` action — define variables inline within flows

**Performance Testing**
- `ghostrun perf:run <flow>` — run load tests with configurable VUs and duration
- `ghostrun perf:run <flow> --report html` — HTML performance report with p50/p95/p99 charts
- `ghostrun perf:compare <run1> <run2>` — side-by-side comparison of two perf runs

**MCP Server**
- Full MCP server (`mcp-server.js`) exposing 7 tools: `list_flows`, `get_flow`, `run_flow`, `get_run_result`, `list_runs`, `delete_flow`, `get_status`
- `run_flow` delegates to the CLI via `--output json` — always in sync, no duplication
- Works with Claude Desktop, Cursor, and any MCP-compatible client

**Templates** (installed via `ghostrun store install`)
- `github-login` — GitHub OAuth flow
- `checkout-flow` — e-commerce checkout automation
- `form-submit` — generic form fill and submit
- `api-auth-flow` — token auth + protected endpoint test
- `api-crud` — full CRUD lifecycle (create → read → update → delete)
- `load-baseline` — warmup → ramp → sustained → cooldown perf baseline

**Misc**
- `ghostrun monitor <url>` — continuous uptime monitoring with alerts
- `ghostrun init` — initialize GhostRun with guided setup
- `ghostrun store list` / `ghostrun store install` — template marketplace
- `--visible` flag on `learn` / `run` — show the browser window during execution
- SQLite-backed storage (`~/.ghostrun/data/ghostrun.db`)
- AI-powered failure summaries (requires `GHOSTRUN_ANTHROPIC_API_KEY`)

---

## Versioning

GhostRun follows [Semantic Versioning](https://semver.org/):
- **MAJOR** — breaking changes to CLI commands or flow JSON schema
- **MINOR** — new commands, new flow actions, new MCP tools
- **PATCH** — bug fixes, performance improvements, doc updates
