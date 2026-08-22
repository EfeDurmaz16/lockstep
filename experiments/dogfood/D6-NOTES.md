# D6 after the five earliest blockers

Fixed, each with a test:

1. F01. `pnpm --dir <lockstep> lockstep …` from another directory no longer loads Harbor. Compiler cwd plus a different `INIT_CWD` looks for the user's project only.
2. F02. A relative spec that exists in `INIT_CWD` resolves there.
3. F03. `init` keeps `openapi.json` and sets `api.spec` to it. It does not write a Customer API stub yaml.
4. F05. Generated TypeScript constructor no longer uses parameter properties. Node 22 strip-types can `import` `sdk.ts`.
5. F08. Python `pick()` also replaces `.` in operation ids. Grain `ProductCatalog.list` hits `ProductCatalog_list`.

## D3 re-run (scratch-kit-after)

From `experiments/dogfood/scratch-kit-after` with only `openapi.json`:

| Step | Result |
| --- | --- |
| `pnpm --dir lockstep lockstep inspect` | usage, not Harbor |
| `inspect ./openapi.json` | Grain 5 ops |
| `init` | `spec: ./openapi.json`, no stub yaml |
| `inspect` | Grain |
| `generate` | 22 files |
| `check` | PASS, all four claims |
| `pnpm add` + `node` import | `typeof function` |
| three tasks vs reference server | catalog 5, search 5, cart `addtocart_10` |

Wall time inspect through check: **5 seconds**. Import and three tasks: under 1 second more.

Interventions after: **0**.

DFK before: unreached, 15 min, 8 interventions.
DFK after: reached for import, **1 minute, 0 interventions**. Names are still mashed. That is leftover annoyance, not a closed blocker.

FIXED: 5 of 13 blockers (F01, F02, F03, F05, F08).
