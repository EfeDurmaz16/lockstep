# Dogfood inventory

Declared 2026-08-23 before any target was scored. Evidence from read-only walks of `~/oss`, `~/work`, `~/catena`, `~/Documents`, and other home project folders. No other repository was modified.

Selection happens in D2. This page only accounts for directories.

Owner: founder means `EfeDurmaz16` personal. Org means Solana Foundation, Catena, Polar, Stripe, Tempo, or another employer. Clone means a third-party tree on this machine.

## Rows

| Path | Owner | OpenAPI | Ops | Shipped SDKs | Server / sandbox | Keep? |
| --- | --- | --- | --- | --- | --- | --- |
| `~/oss/pay` | org (Solana Foundation) | none checked in; runtime `/openapi.json` from provider YAML | ~5 playground | Rust CLI, TS Solana Pay URL lib, Rust MCP. Not HTTP SDKs | `pay server demo`; `debugger.pay.sh` | maybe (small demo spec) |
| `~/oss/pay-kit` | org (Solana Foundation) | none checked in; playground emits OAS 3.1 | ~5 priced discovery | TS, Rust, Go, Python, Ruby, PHP, Lua, Kotlin, Swift | playground `:3000`; `402.surfnet.dev` | yes, maintenance |
| `~/oss/polar` | clone (polarsource) | `docs/openapi.yaml` | 187 | official TS, Python, Go, PHP | local `:8000`; `sandbox-api.polar.sh` | maybe, maintenance, not founder |
| `~/work/sardis` | founder | none in-tree; hosted `api.sardis.sh/api/v2/openapi.json` advertised | many `/api/v2/*` | published TS, Python, MCP | no API in this checkout; hosted only | maybe, maintenance; live writes forbidden |
| `~/Documents/grain` | founder | generated seed `fullstack_commerce.openapi.json.golden` | 5 | Grain emits a Fetch client; not a published HTTP SDK | local `@grain/server` `:3000` | maybe, kit (fixture API) |
| `~/work/agentbox` | founder | none | 14 Axum worker routes | Rust CLI/client, not published | loopback worker `:8787` | no spec |
| `~/oss/capsule` | founder | none | 0 HTTP | unpublished TS facade | Docker mock | not an HTTP API |
| `~/oss/lattice` | founder | none | UI BFF only | none | Next local | not a product API |
| `~/atlas` | founder | planned only | 0 | none | none | docs pack |
| `~/work/solana-receive` | founder | IDL, not OpenAPI | 8 on-chain ixs | JS Codama client | Surfpool, no HTTP | not HTTP |
| `~/catena/catena-x402-*` | org (Catena), written by Efe | none | 0-3 demo routes | none (consumes x402) | local seller / MCP | demos |
| `~/oss/did-jwks` | org (Catena) | none | 0 | npm `did-jwks` | none | library |
| `~/oss/mpp-specs` | org (Tempo/Stripe) | none | RFC only | none | none | protocol draft |
| `~/oss/stripe-mpp-java` | org (Stripe) | none | protocol | this is the Java SDK | Tempo node | clone |
| `~/oss/stripe-mpp-rb` | org (Stripe) | none | demo `/free` `/paid` | this is the Ruby SDK | Tempo node | clone |
| `~/work/diemission` | school + Efe | none | ~80 Express | none | `:5007` | school, no spec |
| `~/work/shopify` (`wide-convert`) | founder | none | ~24 Hono | none | Worker | no spec |
| lockstep Harbor | house | yes | 12 | generated | reference | house, not a customer |

## Checked and rejected

| Path | Reason |
| --- | --- |
| `~/oss/polar-11607`, `polar-9084` | worktrees of `~/oss/polar` |
| `~/oss/agave`, `agave-de7290`, `agave-e4a7392f` | Anza validator. JSON-RPC/gRPC, not REST |
| `~/oss/ai-gateway-provider-php` | Vercel PHP provider, not an API |
| `~/oss/ai-visibility` | killed scripts, no repo |
| `~/oss/alpenglow-hunt` | bounty notes |
| `~/oss/buzz` | Block Nostr workspace |
| `~/oss/centaur` | Paradigm agent platform, no spec |
| `~/oss/evmbench` | Paradigm vuln harness |
| `~/oss/fx` | Vercel Zig agent CLI |
| `~/oss/monad-ts` | chain libs |
| `~/oss/ref-domain-sdk`, `ref-email-sdk`, `ref-files-sdk`, `ref-sandbox-sdk` | adapter SDKs over other hosts |
| `~/oss/ref-qkniep`, `ref-quint` | Alpenglow sim / Quint spec |
| `~/oss/tmp` | scratch invoices |
| `~/oss/mpp-audit`, `mpp-prs` | clone farm and PR checkouts |
| `~/work/solana-receive-fail-closed`, `solana-receive-internal`, `solana-receive-repo-hygiene` | worktrees / notes of solana-receive |
| `~/catena` (folder) | workspace, not a repo |
| `~/oss/did-jwks` | DID library |
| `~/Documents/sardis-studio` | GTM folder, no API |
| `~/design_handoff_meridian`, `~/meridian.zip` | email client + design zip. No product HTTP API |
| `~/engine` | on-device Swift toolkit |
| `~/gstack`, `gstack/intent-native-mobile` | skill factory / thesis |
| `~/inm` | research notes |
| `~/Projects/efe-portfolio` | static site |
| `~/work/agit` | agent VCS, no public HTTP API |
| `~/work/query-lab` | Go kata lab |
| `~/work/site` | personal Next site |
| `~/agent-port-pack` | portable agent rules |
| `~/atlas-archive` | rejected UI prototypes |
| lockstep | house tool. Harbor is a reference, not a customer |
| OSP | not found. Intended `EfeDurmaz16/osp`, no checkout |
| FIDES | not found as a repo. Agentbox mention + Fresh-Migration bundle only |
| OAPS | not found as a repo. Agentbox stub + bundle |
| Switchboard | not found as a repo. Agentbox stub + bundle |
| Aspendos | not found. Bundle only, no working tree |

## Notes for D2

The machine does not have a clean founder-owned public HTTP API that already has a checked-in OpenAPI and does not already ship an SDK.

Closest kit-shaped objects: Grain commerce seed (5 ops, founder, local server, no published SDK) and the pay / pay-kit playground specs (org-owned, 5 ops, emit OpenAPI at runtime).

Closest maintenance-shaped objects: pay-kit (nine languages) and Sardis (TS + Python + MCP, hosted spec, no local API). Polar ships SDKs and a spec but is not founder-owned.
