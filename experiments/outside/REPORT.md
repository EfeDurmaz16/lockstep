# Outside campaign

Law: `docs/outside-campaign-prompt.md`. Nothing here outruns the cells below.

The oracle changed three times: a live API we do not own, a spec that met a criterion written before the score, and two agents that were not told how the product works.

## The sentence

This product found a live nullability lie on GitHub's own description, without a credential, from a slice declared before the first request, and anyone with the repo can replay it from the committed cache. A stranger with the tarball and the published install docs can now get a verified Grain client. Those two facts do not depend on us having chosen the judge.

They do not say the generated names on a hard spec are shippable. MHARD is 0/73. They do not say blind usability matches the commercial-generator tie. MU3 is 7/9 next to MU2 47/48.

## MLIE

| | n |
| --- | ---: |
| Declared GET rows | 16 |
| Candidates | 1 |
| Confirmed | 1 |
| Refuted | 0 |

Confirmed: `GET https://api.github.com/orgs/github` returns `company: null` and `email: null`. Published `organization-full` types both as `string` with no `nullable`. `twitter_username` on the same object is nullable and was not a candidate.

Cache: `experiments/outside/cache/github/`. Offline proof: `test/outside-o2.test.ts`. Notes: `SLICE.md`, `MLIE.md`, `O2.md`.

## Hard input

Criterion: `CRITERION.md`. Table: `SCORING.md`. 117 unique files. One row meets all four: **httpbin** (73 ops, 0 schemas, mash 100%, desc 15.5%, hardness 2.991). Attio is second and misses few-schemas. GitHub does not meet. GitHub was the O1 host, not the O3 input.

## MHARD

Declared in `MHARD-DECLARE.md` before generate. Human name is the operationId. Httpbin has none, so that id is the parser fallback.

| Metric | Value |
| --- | --- |
| MHARD | 0/73 |
| MHARD-role | 4/73 |
| MN held-out (unchanged) | 125/2451 |

Unshippable names: numbered collision leftovers (`anything_update_4`, `digestAuth.auth_get_31`, …), `anything.anything`, `list` plus pager on singleton GETs, `delete_.delete`. Full list: `MHARD.md`. Spec stayed off git.

## FRESH2

| Class | FRESH | FRESH2 |
| --- | ---: | ---: |
| blocker | 1 | 0 |
| workaround | 1 | 2 |
| annoyance | 3 | 4 |
| **total** | **5** | **6** |

Import yes. Check PASS. The FRESH blocker (N02) is gone. The count went up under tarball-only docs and no token. Workarounds: pnpm 11 `devEngines` range (not ours); init stub when the spec is not in the project directory yet (hours, written). Annoyances: repo-first README, incomplete docs pack, `LOCKSTEP_TOKEN` hint when auth is none (hours, written). Notes: `FRESH2.md`.

## MU3

Declared in `MU3-DECLARE.md`. Three derived tasks. Three models. Naming only.

| Run | Mapped |
| --- | --- |
| MU3 httpbin | **7/9** |
| MU2 commercial generators | 47/48 vs 47/48 |
| Stripe + Slack after pager rename | 21/27 vs 27/27 handwritten |

Grok 1/3. Sol 3/3. Opus 3/3 on the mapped key. Different spec and task count than MU2. Do not scale 7/9. Notes: `MU3.md`.

## Regression

`pnpm check` at O6: 458 passed, 3 skipped (two live PokeAPI hosts gated, one optional GitHub re-run). Four claims still pass on Harbor in that suite.

Not re-run as corpus jobs: M3C 22/24 ≤30, 18/23 mid, 7/10 first 10 over 100. MD mean 98.8 with the PKG-01 caveat. MN held-out 125/2451. MU2 47/48. MSTAB, MI 100 (60/60 incidents, 10/10 rules), DET. Those stay the prior cells. This campaign did not claim a new value for them.

F23 still hours (one playground field). F29 still a week if kind comes from content-type.

## What this is not

Harbor is a reference environment, not a customer. Grain is a fixture. httpbin is a playground spec. A confirmed GitHub finding is not a customer. GET only. No credential.
