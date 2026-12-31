# GhostRun

**The local-first QA agent for SaaS teams.**

Record browser flows once, replay them in CI, monitor staging, and let AI assistants run your test suite via MCP — all on your machine. No cloud account required. Secrets stay in env vars and CI secrets, not in the npm package.

[![npm version](https://img.shields.io/npm/v/ghostrun-cli)](https://www.npmjs.com/package/ghostrun-cli)
[![GitHub release](https://img.shields.io/github/v/release/TechBuiltBySharan/ghostrun?include_prereleases&label=release)](https://github.com/TechBuiltBySharan/ghostrun/releases)
[![CI](https://github.com/TechBuiltBySharan/ghostrun/actions/workflows/ci.yml/badge.svg)](https://github.com/TechBuiltBySharan/ghostrun/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node](https://img.shields.io/badge/node-%3E%3D22.14.0-brightgreen)](https://nodejs.org/)

> **AI agents (Claude, Cursor, etc.):** start with [AGENTS.md](AGENTS.md) — capabilities, auth patterns, MCP workflows, and SaaS readiness.

## Why GhostRun?

| Capability | GhostRun |
|------------|----------|
| Browser + API + load tests | One CLI, one project workspace (`.ghostrun/`) |
| SaaS staging auth | Form login, OTP bypass, bearer — Mailpit optional |
| Multi-tenant verification | `db:query` / `db:assert` against staging Postgres (RLS checks) |
| Webhook testing | `webhook:wait`, `webhook:assert`, `assert:webhook-signature` |
| Flow discovery | `ghostrun explore <url>` — BFS crawl + AI flow suggestions |
| AI assistant integration | MCP server for flows, suites, results and repairs |
| CI/CD gate | `--ci`, JUnit, `report publish`, GitHub issues |
| Failure reporting | Evidence bundle + Run Report v2 per run |
| Self-healing | Reviewable repair proposals (never silent in CI) |
| Monitoring | Intervals, cron, Slack/webhook alerts |

## Install

**For the 2.0 QA pilot, pin this exact prerelease once published** (the stable npm `latest` tag is still 1.3.0). Alpha.23 requires Node.js 22.14.0+ and Node-API 10; use a current patched Node 22 or 24 LTS. See [native runtime requirements](docs/native-runtime.md).

```bash
npm install --save-dev --save-exact ghostrun-cli@2.0.0-alpha.23
npx --no-install ghostrun --version   # Must report 2.0.0-alpha.23
npx --no-install ghostrun             # interactive .ghostrun/ setup
npx --no-install ghostrun audit
```

For a global CLI (used in the examples below), run `npm install -g ghostrun-cli@2.0.0-alpha.23`. For project-local installations, prefix the examples with `npx --no-install`. The moving prerelease tag is `npm install -g ghostrun-cli@next`; pin an exact version for CI or shared use. Plain `npm install -g ghostrun-cli` installs stable 1.3.0, which does not support the 2.0 suite commands in this README. This is an alpha pilot, not a promotion of the stable tag. Alpha.23 includes native SQLite artifacts; installation still depends on platform compatibility and keytar requirements. For browser flows, install the browser matching the locked Playwright dependency.

Use staging or local trusted data only during the pilot. Alpha.19 includes the [local dashboard hardening](docs/security.md). Keep it on loopback; do not expose it to other users or networks. The older alpha.18 dashboard lacks these protections. The published alpha.19 [MySQL checks](docs/mysql-fixture-experiment.md) are local synthetic fixtures only. Alpha.20 extends this with explicitly authorized [MySQL staging TLS checks](docs/mysql-staging-tls.md). This is experimental, and does not support production databases.

## Upgrading to alpha.23

Alpha.23 is a release candidate; publication requires the installed-package gate to be green. It retains alpha.22 fixes for asynchronous downloads, strict-CSP waits and screenshot privacy, and adds authentication readiness, suite portability and session reuse, explicit teardown, XLSX checks, an optional test inbox, bounded assertions, configured screenshot masks and dry-run planning. See the [alpha.23 staging QA reference](REFERENCE.md#alpha23-staging-qa).

- Flow inputs resolve in priority order: explicit `--var KEY=value`, profile `variables`, the project's `.ghostrun.env`, then the process environment. An unresolved placeholder fails the flow (exit 1) instead of being passed through. Invalid configuration, unknown command/flag, explicit missing profile and unsupported Node (<22.14.0) exit 2; actual test failures exit 1.
- Reimporting an existing flow updates it in place instead of silently creating a duplicate; existing identity and version are retained. Use `ghostrun flow:import file.flow.json --as-new` only for a deliberately distinct import with its own unique name. Duplicate names fail rather than guessing.
- Page `eval` is disabled by default, including outside CI. The flow action itself is unchanged; migrate only trusted projects as shown below. Do not enable it globally or for imported flows you have not reviewed.
- Remote MySQL remains experimental: set `policies.allowRemoteMysql=true` in the trusted project's config, list exact staging certificate DNS names in `services.mysql.allowedHosts` (literal IP endpoints are not supported for this initial staging pilot), require TLS certificate chain and hostname verification, and use a separate least-privilege SELECT-only staging account. Production is unsupported. See the [MySQL staging guide](docs/mysql-staging-tls.md).

### Page script migration (trusted projects only)

Before (default, `eval` fails):

```json
{ "policies": { "allowPageScripts": false } }
```

After (explicit project-level opt-in): merge the following setting into the trusted project's `.ghostrun/config.json`, preserving its other settings.

```json
{ "policies": { "allowPageScripts": true } }
```

For file exports, prefer built-in `capture:download` and `assert:csv`. They require no page-script opt-in and wait for the payload instead of relying on screenshots:

```json
[
  { "id": "export", "type": "action", "action": "capture:download", "selector": "#export", "timeoutMs": 5000 },
  { "id": "check", "type": "action", "action": "assert:csv", "headers": ["Name", "City"], "rows": [["Alex", "Mysuru"]] }
]
```

For other asynchronous page results, use a trusted `wait:condition` action or return a Promise from `eval` (bounded by its step timeout). Both work with a strict CSP for supported expressions. Never depend on screenshot timing. See [page script migration](REFERENCE.md#page-script-migration) for details. Runs are deterministic by default; model analysis is explicit via `--ai`, and repair suggestions never mutate the stored flow during execution.

Release candidates must pass `npm run qa:release` on Node 22.14 and 24, using local fixtures and the actual installed tarball. The gate checks both correct and deliberately incorrect outcomes, strict CSP, screenshot privacy, CLI and MCP contracts and verified read-only MySQL TLS. CI attaches the Markdown report and JUnit results. Alpha.23 additionally requires G23-01–21, with G23-21 explicitly proving all prior checks pass.

Review each page script and the browser target before enabling it; scripts execute in the page's context with the browser session's permissions. Prefer built-in actions for ordinary tests. This is not a sandbox for untrusted JavaScript.

## Quick Start

```bash
# Record a browser flow
ghostrun learn https://staging.yourapp.com

# Or auto-discover candidate flows from a staging URL (BFS crawl + AI)
ghostrun explore https://staging.yourapp.com

# Or interactive menu
ghostrun author

# Run against staging (set password in env first)
export STAGING_QA_PASSWORD='your-qa-password'
ghostrun run login --profile staging

# CI mode
ghostrun run smoke --profile staging --ci --reporter junit

# Publish artifacts for CI dashboard
ghostrun report publish --dir ./test-results/
```

## Project workspace

Each app repo gets its own `.ghostrun/`:

- **Commit:** `profiles/`, `flows/`, `suites/`
- **Gitignore:** `data/`, `runs/`, `auth/secrets/`, `auth/storage-state/`, and the project-root `.ghostrun.env` / `.env` files. Keep secrets out of committed profiles and flows.

Database: `.ghostrun/data/ghostrun.db` (per repo, not global).

See [docs/workspace.md](docs/workspace.md).

## SaaS auth (no Mailpit required)

```bash
ghostrun profile create staging https://staging.example.com
ghostrun profile use staging
export STAGING_QA_PASSWORD='...'
ghostrun run checkout --profile staging
```

Profile template: `templates/ghostrun-profile-staging-minimal.json`

Optional Mailpit for magic-link flows only — see [AGENTS.md](AGENTS.md#optional-mailpit-magic-link-flows-only).

**Phone / WhatsApp OTP (staging bypass):** use `auth.strategy: otp-bypass` with `STAGING_TEST_OTP=000000` (or your staging test code). Template: `templates/ghostrun-profile-staging-otp-example.json`

**Multi-tenant RLS checks:** add `profile.services.postgres` and use `db:assert` steps after browser flows — see [REFERENCE.md](REFERENCE.md#flow-actions).

## MCP Server

Connect Claude Desktop or Cursor to run flows, inspect failures, and review repairs:

```json
{
  "mcpServers": {
    "ghostrun": {
      "command": "ghostrun-mcp",
      "cwd": "/path/to/your-saas-app"
    }
  }
}
```

Since alpha.20, `run_suite` accepts `suiteName` or its compatibility argument alias `suite`; `list_suites` discovers saved suites, and `get_status` reports runtime package and native SQLite versions. Suite execution uses CI/no-AI mode and returns the actual run result.

Full setup: [MCP-SETUP.md](MCP-SETUP.md) · Agent guide: [AGENTS.md](AGENTS.md)

## Key commands

| Command | Description |
|---------|-------------|
| `ghostrun` | Home menu (zero-config entry) |
| `ghostrun learn <url>` | Record a flow |
| `ghostrun explore <url>` | Auto-discover flows via BFS crawl + AI |
| `ghostrun run <id> --profile staging --ci` | Run in CI mode |
| `ghostrun suite:run smoke --ci` | Run a suite |
| `ghostrun report publish --create-issues` | CI artifacts + GitHub issue |
| `ghostrun repair list` | Review failure fixes |
| `ghostrun doctor` | Health check |
| `ghostrun services doctor` | Diagnose configured optional integrations; not a live MySQL connection test |

Full reference: [REFERENCE.md](REFERENCE.md)

## CI/CD

```yaml
jobs:
  qa:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci && npx playwright install chromium
      - run: ghostrun suite:run smoke --profile staging --ci --reporter junit
        env:
          STAGING_QA_PASSWORD: ${{ secrets.STAGING_QA_PASSWORD }}
      - run: ghostrun report publish --dir ./test-results/
        if: always()
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: ghostrun-results
          path: test-results/
```

Details: [docs/ci-cd.md](docs/ci-cd.md)

## Documentation

| Doc | Audience |
|-----|----------|
| [AGENTS.md](AGENTS.md) | **AI agents** — start here |
| [docs/getting-started.md](docs/getting-started.md) | Human onboarding |
| [REFERENCE.md](REFERENCE.md) | Complete CLI reference |
| [MCP-SETUP.md](MCP-SETUP.md) | MCP configuration |
| [docs/workspace.md](docs/workspace.md) | `.ghostrun/` layout |
| [docs/security.md](docs/security.md) | Secrets & privacy |
| [CHANGELOG.md](CHANGELOG.md) | Version history |

## Development

```bash
npm install
npm run build
npm run test:unit    # 108+ tests
```

## Contributing

Issues and pull requests are welcome on [GitHub](https://github.com/TechBuiltBySharan/ghostrun).

- [Contributing guide](CONTRIBUTING.md)
- [Code of conduct](CODE_OF_CONDUCT.md)
- [Security policy](SECURITY.md)
- [Changelog / release history](CHANGELOG.md)
- [Open issues](https://github.com/TechBuiltBySharan/ghostrun/issues)

## License

MIT
