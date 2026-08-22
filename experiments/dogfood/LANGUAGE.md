# Language costing (D7)

Measured, not implemented. Maintenance target: pay-kit. Executed today: TypeScript and Python. **NOT COVERED (7):** Rust, Go, Ruby, PHP, Lua, Kotlin, Swift.

DECISIONS splits two jobs:

| Job | Today | Rule |
| --- | --- | --- |
| Emit a language | allowed | Go already ships as `sdk.go`, labeled outside conformance |
| Execute a language (four claims) | refused | until a paying customer requires it |

## Candidate

Most valuable uncovered pay-kit language: **Rust**. It is first-class in the pay-kit README (server and client), next to TypeScript.

Cheapest execute candidate if a customer ever pays: **Go**. The emitter already exists.

This page costs both. The recommendation is not to start either.

## Reference points that already exist

### Go emitter

`generateGoSdk` in `src/generate.ts` is 84 lines. It emits `net/http`, `any` returns, and string methods from operation ids. Claim 4 refuses unlabeled Go examples. `lockstep check` does not run `sdk.go`.

### Python execute

`runPython` in `src/harness.ts` plus `src/py-wire.ts` (~200 lines of process-local recording for httpx, urllib, aiohttp, requests). Compare, scenario walk, and `lockstep check` claim 1 already depend on this. Loading a published package is `importlib` from a file path, plus adapter `pick()`.

That pair is the cost baseline for "one more execute language."

## Cost (engineering days, one person who already knows this repo)

| Work | Go (emit exists) | Rust (no emit) |
| --- | ---: | ---: |
| Emitter (types, errors, auth, pagination, SSE later) | 3–5 to leave `any` | 10–20 |
| Harness: run, record wire, compare bodies | 8–15 | 12–20 |
| Load a published package (module / crate) | 3–5 | 5–8 |
| Adapter draft (`lockstep adapt`) | 5–8 | 8–12 |
| Ongoing per Lockstep release | 0.5–1 | 1–2 |

Go execute total to a Harbor-green claim 1: **about 20–30 days**. Rust emit plus execute: **about 35–55 days**. Neither includes making adapt honest on a payment-gate library (D4 H1). That is a product-shape problem, not a language problem.

pay-kit Go already exists as a first-party SDK. Emitting a second Go client does not audit that SDK. Execute plus adapt would.

## Recommendation

Do not add an execute language in this campaign.

If a paying customer requires four-claim coverage of a Go SDK, start with Go. The emitter is the cheap part. The harness is the bill.

If the goal is "cover pay-kit," Rust is the language that matters and the more expensive one. It does not help until adapt stops assuming HTTP clients.

## BLOCKED

Adding an execution language is the founder's decision. DECISIONS already refused it. This page does not change that.
