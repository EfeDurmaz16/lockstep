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
| `generate` | Write SDK, CLI, `mcp.ts`, docs, skills, package.json, lockfile |
| `polish` | Prose-only docs into `lockstep.lock` |
| `upgrade` | Accept a frozen naming bump. `--accept key` or `--accept-all` |
| `check` | Regenerate fresh temporary surfaces, then run sampled client, CLI, direct `mcp.ts`, and README-example checks against a local reference server |
| `check --against <url>` | Probe every parameter-free GET, then compare temporary generated clients and, where comparable, the generated reference server with an independent oracle. All-no-status discovery is unreachable; no candidates or reachable zero coverage is inconclusive |
| `check --emulate <service>` | Same, with the oracle stood up as a loopback fixture from the pinned optional `emulate` peer. Measures generator compatibility, not vendor truth |
| `propose` | High-signal scenarios. Humans replace `TODO_*` |
| `serve` | Reference server from the model |
| `diff` | Predicted impact. Exit 0 |
| `diff --observe` | Executed impact on the v2 reference API |
| `diff --observe --base-url` | Live GET probes. Exit 1 only if a predicted removal is gone |
| `regenerate` | Which generated files change |
| `pr-check --base <ref>` | Spec pull request: breaking changes, methods and files per SDK, docs lines affected. Posts one comment and a check run with `--write`. See [github.md](github.md) |
| `bump --base <ref>` | Semver bump per SDK and a changelog entry from the diff. `--write` sets `publish.version` and `CHANGELOG.md` |
| `sync` | One fix pull request per generated SDK repository, one issue per hand-written one. Dry run unless `--write` |
| `audit` | Published clients vs live HTTP |
| `audit --demo` | Harbor before/after folders and `harbor-demo.html` |
| `trust` | Integrator folder: response and auth-class drift vs live GET, plus published-SDK lag and explicit coverage |
| `adapt` | Draft a published-SDK adapter from a sandbox install |
| `run` | Generate a kit into `lockstep-out` from one OpenAPI path or URL |
| `init` | Write `lockstep.yaml` |

Lab commands stay behind `lockstep help --all`.

JSON: `diff --json`. Exit codes: 0 success or predicted-only, 1 failed or inconclusive check, observed break, or audit findings, 2 usage error.

See `docs/config.md` for `lockstep.yaml`.
