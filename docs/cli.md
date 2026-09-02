# CLI

The product command is `lockstep` after install, or `pnpm lockstep` in this repository after `pnpm build`.

```bash
pnpm lockstep help
pnpm lockstep help diff
pnpm lockstep help --all
```

| Command | Job |
| --- | --- |
| `inspect` | Read the model |
| `generate` | Write SDK, CLI, MCP-shaped dispatch module, docs, skills, package.json, lockfile |
| `polish` | Prose-only docs into `lockstep.lock` |
| `upgrade` | Accept a frozen naming bump. `--accept key` or `--accept-all` |
| `check` | Sample generated surfaces against a local reference server |
| `check --against <url>` | Sample generated SDKs against an independent HTTP oracle on covered GETs. Zero coverage is inconclusive; uncovered ops are gaps, never red |
| `check --emulate <service>` | Loopback fixture from the pinned optional `emulate` peer. Measures generator compatibility, not vendor truth |
| `propose` | High-signal scenarios. Humans replace `TODO_*` |
| `serve` | Reference server from the model |
| `diff` | Predicted impact. Exit 0 |
| `diff --observe` | Executed impact on the v2 reference API |
| `diff --observe --base-url` | Live GET probes. Exit 1 only if a predicted removal is gone |
| `regenerate` | Which generated files change |
| `audit` | Published clients vs live HTTP |
| `audit --demo` | Harbor before/after folders and `harbor-demo.html` |
| `trust` | Integrator folder: spec vs live GET, plus published-SDK lag |
| `adapt` | Draft a published-SDK adapter from a sandbox install |
| `run` | Generate a kit into `lockstep-out` from one OpenAPI path or URL |
| `init` | Write `lockstep.yaml` |

Lab commands stay behind `lockstep help --all`.

JSON: `diff --json`. Exit codes: 0 success or predicted-only, 1 observed break or audit findings, 2 usage error.

See `docs/config.md` for `lockstep.yaml`.
