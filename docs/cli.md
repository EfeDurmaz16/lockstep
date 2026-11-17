# CLI

The product command is `lockstep` after install, or `pnpm lockstep` in this repository after `pnpm build`.

```bash
pnpm lockstep help
pnpm lockstep help diff
pnpm lockstep help --all
```

| Command | Job |
| --- | --- |
| `inspect` | Read the model and list what the spec declares that the kit does not carry (`docs/omissions.md`). `--fetch-refs` reads remote `$ref` URLs first |
| `generate` | Write SDK, CLI, `mcp.ts`, docs, skills, package.json, lockfile |
| `polish` | Prose-only docs into `lockstep.lock` |
| `upgrade` | Accept a frozen naming bump. `--accept key` or `--accept-all` |
| `check` | Regenerate fresh temporary surfaces, then run sampled client, CLI, direct `mcp.ts`, and README-example checks against a local reference server |
| `check --max-omitted <n\|n%>` | Fail only when unwaived omitted operations exceed a count or a share of declared operations. Default `10%`. `0` restores the strict gate |
| `check --no-sweep` | Do not exercise the modeled operations no sampled scenario reached; they are reported as skipped |
| `check --require-oracle` | Fail when the raw-spec oracle cannot run because the source is not an OpenAPI or Swagger document. `--max-omitted`, `--no-sweep` and `--require-oracle` apply to the local check only; with `--against` or `--emulate` they exit 2 |
| `check --json` | Print the `lockstep.check/v2` result: coverage counts, claims, oracle violations, and one row per declared operation |
| `check --against <url>` | Probe every parameter-free GET, then compare temporary generated clients and, where comparable, the generated reference server with an independent oracle. All-no-status discovery is unreachable; no candidates or reachable zero coverage is inconclusive |
| `check --emulate <service>` | Same, with the oracle stood up as a loopback fixture from the pinned optional `emulate` peer. Measures generator compatibility, not vendor truth |
| `propose` | High-signal scenarios. Humans replace `TODO_*` |
| `serve` | Reference server from the model |
| `diff` | Predicted impact. Exit 0 |
| `diff --observe` | Executed impact on the v2 reference API |
| `diff --observe --base-url` | Live GET probes. Exit 1 only if a predicted removal is gone |
| `regenerate` | Which generated files change |
| `audit` | Published clients vs live HTTP |
| `audit --demo` | Harbor before/after folders and `harbor-demo.html` |
| `trust` | Integrator folder: response and auth-class drift vs live GET, plus published-SDK lag and explicit coverage |
| `adapt` | Draft a published-SDK adapter from a sandbox install |
| `run` | Generate a kit into `lockstep-out` from one OpenAPI path or URL |
| `init` | Write `lockstep.yaml` |

Lab commands stay behind `lockstep help --all`.

JSON: `diff --json`. Exit codes: 0 success or predicted-only, 1 failed or inconclusive check, observed break, or audit findings, 2 usage error.

See `docs/config.md` for `lockstep.yaml`.
