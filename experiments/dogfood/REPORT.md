# Dogfood report

Law: `docs/dogfood-campaign-prompt.md`. Full friction log: `FRICTION.md`.

## DFK

| | Minutes | Interventions | Importable? |
| --- | ---: | ---: | --- |
| Before D6 | 15 | 8 | no. Node died on `sdk.ts`. Check red |
| After D6 | 1 | 0 | yes, as source. Names still mashed |

After: `scratch-kit-after`. `inspect ./openapi.json` → `init` → `generate` → `check` in 5 seconds. `pnpm add` + Node import + three tasks against the reference server worked.

## DFM (pay-kit)

| Class | n |
| --- | ---: |
| client | 0 |
| spec | 4 |
| harness | 9 |

Audit printed 10 "published client" findings. All harness. Honest adapt coverage: **0/5**. npm `@solana/pay-kit@0.8.0` false-mapped 4/5 to `store.list` / `store.get`.

**NOT COVERED (7):** Rust, Go, Ruby, PHP, Lua, Kotlin, Swift.

## FRIC

29 entries in `FRICTION.md`. 13 blocker, 4 workaround, 12 annoyance.

## FIXED

5 of 13 blockers (38%).

| Id | Fix |
| --- | --- |
| F01 | do not load Harbor when `pnpm --dir` cwd is this repo and `INIT_CWD` is not |
| F02 | resolve a relative spec from `INIT_CWD` when the file is there |
| F03 | `init` keeps `openapi.json` and sets `api.spec` |
| F05 | generated constructor is strip-types safe |
| F08 | Python pick replaces `.` in operation ids |

## Ranked backlog

Sizes: S = 1–3 days, M = 5–8, L = 15+.

| Rank | Size | What | Why |
| ---: | --- | --- | --- |
| 1 | S | Shape-pass names on Grain-like paths (F09) | Last segment becomes `addtocart` / `grainResourcesProductcatalogList`. This is why the owner still would not ship the kit |
| 2 | S | Generated CI is this repo (F10) | Workflow runs `pnpm lockstep` as if the kit were Lockstep |
| 3 | M | adapt assumes HTTP clients (F18, F19, D4 H1/H2) | 0/5 honest, 4/5 false on npm. Will lie on the next payment-gate library |
| 4 | M | Audit calls adapter miss a client defect (F20) | EXECUTIVE.md said "10 client/API mismatches" |
| 5 | S | `trust` ignores `--registry` (F21) | Scratch adapt is invisible |
| 6 | S | 402 labeled "auth or missing" (F22) | First 4xx is Payment Required |
| 7 | S | README `./sdk.js` vs exports `./sdk.ts` (F06) | Snippet still 404s |
| 8 | S | MCP catalog has no body fields (F12) | Agent 422s on `quantity` |
| 9 | S | Python install name is `sdk` (F11 leftover) | `import grain_generated_api_seed` fails |
| 10 | M | `--from-dir` needs `dist/` and bare `python3` (F15, F16) | Local checkouts do not adapt |
| 11 | L | Execute a third language | Costed in `LANGUAGE.md`. BLOCKED |

Workarounds and leftover annoyances stay in `FRICTION.md`.

## Language

See `LANGUAGE.md`. Do not implement. Go is the cheap execute path (emitter exists, ~20–30 days). Rust is the pay-kit-valuable path (~35–55 days). Founder's decision.

## Would he use this on his own API tomorrow?

No. After D6 he can generate, check, and import a kit in a minute. The single thing that stops him is that he does not have a product HTTP API waiting, and the compiler still names a Grain-shaped spec `grainResourcesProductcatalogList`. He would not put that client in front of anyone. Import worked. Taste did not.
