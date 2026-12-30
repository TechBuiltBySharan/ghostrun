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
| AI assistant integration | MCP server — 16 tools |
| CI/CD gate | `--ci`, JUnit, `report publish`, GitHub issues |
| Failure reporting | Evidence bundle + Run Report v2 per run |
| Self-healing | Reviewable repair proposals (never silent in CI) |
| Monitoring | Intervals, cron, Slack/webhook alerts |

## Install

**For the 2.0 QA pilot, pin the published prerelease** (the stable npm `latest` tag is still 1.3.0). The forthcoming alpha.19 source requires Node.js 22.14.0+ and Node-API 10; use a current patched Node 22 or 24 LTS. Until alpha.19 ships, the published alpha.18 uses its original Node 20+ contract. See [native runtime requirements](docs/native-runtime.md).

```bash
npm install --save-dev --save-exact ghostrun-cli@2.0.0-alpha.18
npx --no-install ghostrun --version   # Must report 2.0.0-alpha.18
npx --no-install ghostrun             # interactive .ghostrun/ setup
npx --no-install ghostrun audit
```

For a global CLI (used in the examples below), run `npm install -g ghostrun-cli@2.0.0-alpha.18`. For project-local installations, prefix the examples with `npx --no-install`. The moving prerelease tag is `npm install -g ghostrun-cli@next`; pin an exact version for CI or shared use. Plain `npm install -g ghostrun-cli` installs stable 1.3.0, which does not support the 2.0 suite commands in this README. This is an alpha pilot, not a promotion of the stable tag. The alpha.18 native SQLite dependency may require a C/C++ build toolchain on Node 22/24. The forthcoming alpha.19 source bundles native SQLite artifacts; installation still depends on platform compatibility and keytar requirements. For browser flows, install the browser matching the locked Playwright dependency.

Use staging or local trusted data only during the pilot. The published alpha.18 dashboard is **not** the hardened source dashboard described in [docs/security.md](docs/security.md); do not launch or expose that published dashboard for shared use. Prefer the deterministic CLI until the dashboard hardening is included in a separately verified release.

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
- **Gitignore:** `data/`, `runs/`, `auth/secrets/`, `auth/storage-state/`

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
| `ghostrun services doctor` | Optional Mailpit/webhooks only |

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
