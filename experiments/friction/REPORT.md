# Friction campaign report

Law: `docs/friction-campaign-prompt.md` F7. Cluster table: `CLUSTERS.md`. F5 notes: `F5-NOTES.md`. F6 notes: `F6-NOTES.md`. Nothing here outruns those measurements.

Harbor is a reference environment, not a customer. Grain is a committed fixture, not a product API. Pay-kit is a payment-gate library, not an HTTP client of the playground.

## Cluster table

Every dogfood id is in exactly one cluster. 2+3+3+4+1+2+3+3+1+4+1+1+1 = 29.

| Cluster | n | Ids | Defect | Cost |
| --- | ---: | --- | --- | --- |
| C1 Invocation cwd | 2 | F01 F02 | CLI used the compiler process cwd | D6 plus leftover `--out` for files that do not exist yet |
| C2 Init template | 3 | F03 F04 F13 | Init copied the Customer stub and `example-sdk` | F4, one pass. Kit yaml, no published-client stubs |
| C3 TypeScript delivery | 3 | F05 F06 F07 | Source-only kit vs Node 22 and README | F4 decision. PKG-01 tests `exports` → `./sdk.ts` |
| C4 Shape pass | 4 | F09 F25 F26 F29 | Verb leaves and group prefixes became resource names | F3, one pass. F29 written |
| C5 Python package identity | 1 | F11 | Wheel slug vs import `sdk` | F4 decision. Import stays `sdk` |
| C6 MCP catalog | 2 | F12 F28 | Catalog omitted body fields; example was `customers.list` | F4, one pass |
| C7 Adapt mapping confidence | 3 | F18 F19 F20 | Path/verb score 3 written as a map; miss sold as a client lie | F2 plus leftover classless regex |
| C8 Adapt load path | 3 | F15 F16 F17 | `exports` to dist; bare `python3`; registry name | F4, one pass |
| C9 Generated CI | 1 | F10 | Workflow ran `pnpm lockstep` | F4, one pass |
| C10 Trust, propose, check wording | 4 | F21 F22 F23 F24 | Wrong registry, 402 as auth, `TODO_*`, check sounded like audit | F4, one pass. F23 written |
| C11 Hosted spec | 1 | F14 | `402.surfnet.dev/openapi.json` is 404 | Written. No code. We do not own the host |
| C12 House gitignore | 1 | F27 | This repo ignores `generated/` | One exception for `experiments/dogfood/**/generated/` |
| C13 Harness pick | 1 | F08 | Python `pick()` replaced `:` not `.` or `-` | D6 dots plus leftover hyphens |

Differs from the prompt hint as written in `CLUSTERS.md`: adapt is two clusters; F08 is pick, not naming; F10 is CI; MCP is its own cluster; F14 and F27 are split out.

## Metrics

| Id | Baseline | Now | Target |
| --- | --- | --- | --- |
| **FRIC2** | 29 (13 blocker / 4 workaround / 12 annoyance) | **7** (5 / 1 / 1) at F5 | every blocker gone |
| **DFK2** | after D6: 1 min, 0 interventions, one spec | Harbor 0.16 PASS / Grain 0.07 PASS / apple-asc 0.36 PASS; 0 interventions; import ok on all three | measured on three specs |
| **DFM2** | 0 client / 4 spec / 9 harness | **0 / 0 / 10** on honest empty adapters, headline "harness could not drive this client" | harness column honest |
| **FRESH** | unset | **5** (1 blocker / 1 workaround / 3 annoyances) | counted |

Four claims, M3C, MD, MN, MU2, MSTAB, MI, DET: no regress claimed beyond what F2–F4 already measured (MN held-out 125/2451; Grain names `productCatalog` / `checkout`).

FRIC2 blockers from F5 are closed. F23 and F29 remain (workaround and annoyance).

This is the second regression the semantic work caused that a metric did not catch. The first was the pager rename, still unreverted. Both were found by using the product, not by measuring it.

Our measurement environment is not the user's environment. A fresh offline clone used to fail two live PokeAPI tests that every campaign run passed because we had the internet. Every friction campaign from here on runs at least one pass under the conditions a stranger would have: no network beyond the package registry, and no ambient token.

### FRIC2 = 7

Counted the same way as `experiments/dogfood/FRICTION.md`. Only what the F5 run hit.

| Id | Class | What |
| --- | --- | --- |
| N01 | blocker | Harbor Python unauthorized-list sent ambient `LOCKSTEP_TOKEN` |
| N02 | blocker | Grain check Claim 1 on Checkout.start / addToCart vs `{ok: true}` |
| F02 | blocker | `adapt --spec ./openapi.json` and `propose --out` still used compiler cwd |
| F08 | blocker | apple-asc hyphenated operation id missed `pick()` |
| F20 | blocker | Init comment-only Python adapter labeled client |
| F23 | workaround | Quote scenario still `TODO_symbol` |
| F29 | annoyance | fortune / joke / stream stay kind `list` |

F14 host 404 is leftover, not in FRIC2.

After F5, leftover patches closed N01, F02, F08, and F20 on those same steps (`2c52ed6`). Tests: Harbor check with ambient token; `resolveInvocationOut`; hyphen-opid fixture; classless classify. N02 closed after that: action fallback calls `shapeSuccess`; kinds-loop guard in `test/serve.test.ts`. Open from this list: F23, F29.

### DFK2

F5 measured check FAIL on all three, before leftover `2c52ed6`. Re-measured on this tree (inspect → generate → check → Node 22 import, 0 hand-edits):

| | before D6 | after D6 | Harbor | Grain | apple-asc |
| --- | ---: | ---: | ---: | ---: | ---: |
| minutes | 15 | 1 | 0.16 | 0.07 | 0.36 |
| interventions | 8 | 0 | 0 | 0 | 0 |
| import | no | yes | yes | yes | yes |
| check | FAIL | PASS | **PASS** | **PASS** | **PASS** (`--limit 5`; also PASS at 20) |

Harbor is the reference environment and is green. Grain check is green after N02 (0.07 min, check only). apple-asc hyphen pick is gone.

### DFM2

Honest empty adapters, local reference server: 0 client / 0 spec / 10 harness. Headline is the never-drove sentence, not "N client/API mismatches".

Harness 10 is the truth when the adapter is empty. The F2 defect was selling that as a client lie. F18 fortune → `cli.sessions.store.list` is suggestion only.

### FRESH

Docs-only subagent on the Grain fixture. Import yes. Verify was no; the blocker was N02. That check is now PASS. Workaround: no `servers`, fill `baseUrl`. Annoyances: two install stories; `run` missing from `docs/cli.md` (added in this report pass); kit README `pnpm add ./` is from inside `generated/`.

## Unfixed, with reason and size

| Id | Why it stays | Size |
| --- | --- | --- |
| F23 | `symbol` has no example, enum, or default. Inventing `AAPL` is one-spec taste. Check already skips `needsHuman`. | Hours, one playground field |
| F29 | Collection GET with no verb leaf stays kind `list`. A singular/plural heuristic is a new naming rule and was refused in F3. | A week if we want kind from content-type / SSE |
| F14 | Host 404 `NoSuchKey`. We do not own `402.surfnet.dev`. Fixing it means editing pay-kit, which is blocked. | Blocked. Other repo |
| FRESH workaround | Spec has no `servers`. Inspect's `http://127.0.0.1` is a placeholder. Check uses the reference server anyway. | Hours to refuse a missing server instead of inventing one |
| FRESH two installs | Repo `pnpm lockstep` and tarball `pnpm add -D` are both specified. Collapsing them hides the stranger install `test/install.test.ts` proves. | Decision, not a patch |
| FRESH `pnpm add ./` | True when cwd is `generated/`. Changing it to `./generated` breaks the in-folder README. | Hours of wording |

## F4 decisions

1. **Source-only TypeScript kits.** `exports` → `./sdk.ts`. Node 22+ strip-types. No kit dist. No tsx. PKG-01 tests that contract.
2. **Python import is `sdk`.** Wheel name is the slug. README says both.

Recorded in `DECISIONS.md`.

## Would he use this on his own API tomorrow?

No.

N02 is gone. `lockstep check` is green on Harbor, Grain, and apple-asc (`--limit 5`). That was the stated single blocker.

After this campaign he can generate Grain names he would ship (`productCatalog`, `checkout`, not mashed path junk) and import a kit in under a minute on three specs. Adapt no longer writes a false PayKit map.

He still has no founder-owned public HTTP API. Harbor is a reference environment. F23 (`TODO_symbol`) and F29 (fortune / joke / stream kind `list`) remain. Those are not a red Grain check.
