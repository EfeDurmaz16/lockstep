# Outside campaign

Law: `docs/outside-campaign-prompt.md`. Nothing here outruns the cells below.

The oracle changed three times: a live API we do not own, a spec that met a criterion written before the score, and two agents that were not told how the product works.

## The sentence

This product found a live nullability lie on GitHub's own description, without a credential, from a slice declared before the first request, and anyone with the repo can replay it from the committed cache. A stranger with the tarball and the published install docs can now get a verified Grain client. Those two facts do not depend on us having chosen the judge.

They do not say generated names are shippable on a hard spec. That question is unanswered. Httpbin MHARD is NOT MEASURED. On pagerduty we identify the operation three times in four (role 349/465). Convention agreement is 0/465 by construction: they write `listAbilities`, we write `abilities.list`, and `namesAgree` does not fold word order. Blind naming on httpbin is MU3 7/9 on three derived tasks. That is a different spec and task count than MU2 47/48. Do not scale them.

## Measurement defects

The first six measurement defects in this project flattered the product. The seventh made it look worse: httpbin 0/73 was published as evidence that hard-spec names are unshippable. It was a comparison with no ground truth.

The eighth is the same shape on a real spec. 0/465 is real arithmetic on the wrong question. `namesAgree` measures convention. We read it as quality. Pagerduty is verb-first, we are resource-first, so the cell is zero before any name is judged.

Four times this project put a mechanical proxy where a judgement belonged and then read the proxy as the judgement: the pager rename, MN's blended denominator, MHARD on httpbin, and MHARD on pagerduty. Every instrument below states the judgement it stands in for and how it looks wrong when the two come apart.

A rule that only ever catches errors in your favour is not a rule. Declare-before-measure caught the seventh after it damned us, and the eighth after we had already written 0/465 as if it were a ship vote. Retracted cells stay in the log.

## What went right

Eligibility was declared before the pick. The pick was not changed after the number. The collision-integer defect was fixed against a real fixture, not httpbin. Playground artifacts were left alone on purpose, with the reasons written. The defect above is in the instrument, not in that discipline.

## MLIE

Stands in for "the published spec lies about a live GET." Looks wrong if a null is allowed by the spec (`twitter_username`) or if the request is not the documented GET.

| | n |
| --- | ---: |
| Declared GET rows | 16 |
| Candidates | 1 |
| Confirmed | 1 |
| Refuted | 0 |

Confirmed: `GET https://api.github.com/orgs/github` returns `company: null` and `email: null`. Published `organization-full` types both as `string` with no `nullable`. `twitter_username` on the same object is nullable and was not a candidate.

Cache: `experiments/outside/cache/github/`. Offline proof: `test/outside-o2.test.ts`. Notes: `SLICE.md`, `MLIE.md`, `O2.md`.

## Hard input

Criterion: `CRITERION.md`. Table: `SCORING.md`. 117 unique files. One row meets all four: **httpbin** (73 ops, 0 schemas, mash 100%, desc 15.5%, hardness 2.991). Attio is second and misses few-schemas. GitHub does not meet. GitHub was the O1 host, not the O3 input. Hardness was not retuned.

Stands in for "this spec forces the namer to invent." Looks wrong when mash is 100 percent only because every id is missing, which is no ground truth for a later naming score.

## MHARD

Declared in `MHARD-DECLARE.md` before the re-run. Human name is the authored operationId. MHARD runs only when at least half the operations have one.

| Spec | Cell | What it is |
| --- | --- | --- |
| httpbin (O0 winner) | **NOT MEASURED** | 0 authored ids. The old 0/73 compared our names to our own parser fallback. |
| attio (second on hardness) | ineligible | 0 authored ids |
| pagerduty role | **349/465** | we identify what the operation does three times in four |
| pagerduty convention | 0/465 | resource-first vs verb-first; zero by construction |
| name quality on a hard spec | **unanswered** | no instrument; not defined after the look |
| MN held-out (unchanged) | 125/2451 | not rewritten |

Convention stands in for "same spelling after punctuation fold." Looks wrong when both names are fine and differ only by word order. That is this 0/465. `namesAgree` was not retuned.

Role stands in for "did we identify what the operation does." Looks wrong when the authored id is the HTTP verb (`postX` implies action) and we correctly emit create.

Collision integers were a real generator defect. The public alias now uses the HTTP method or a path segment. Test: `test/fixtures/collision-widgets.yaml`, not httpbin. Pagerduty generate: 0 numbered aliases.

Not that defect, and not used to tune the namer: `anything.anything` on `/anything`; `delete_.delete` keyword escape; `list` plus pager on singleton GETs.

Full notes: `MHARD.md`. Specs stayed off git.

## FRESH2

Stands in for "a stranger can install from the tarball and reach a green check." Looks wrong if the count moves because we already had the repo, a token, or the network.

| Class | FRESH | FRESH2 |
| --- | ---: | ---: |
| blocker | 1 | 0 |
| workaround | 1 | 2 |
| annoyance | 3 | 4 |
| **total** | **5** | **6** |

Import yes. Check PASS. The FRESH blocker (N02) is gone. The count went up under tarball-only docs and no token. Workarounds: pnpm 11 `devEngines` range (not ours); init stub when the spec is not in the project directory yet (hours, written). Annoyances: repo-first README, incomplete docs pack, `LOCKSTEP_TOKEN` hint when auth is none (hours, written). Notes: `FRESH2.md`.

## MU3

Declared in `MU3-DECLARE.md`. Three derived tasks. Three models. Naming only.

Stands in for "a model that does not know the product can find the method." Looks wrong when the mapped key counts complete and the English job is still impossible, or when 7/9 is scaled against 47/48.

| Run | Mapped |
| --- | --- |
| MU3 httpbin | **7/9** |
| MU2 commercial generators | 47/48 vs 47/48 |
| Stripe + Slack after pager rename | 21/27 vs 27/27 handwritten |

Grok 1/3. Sol 3/3. Opus 3/3 on the mapped key. Different spec and task count than MU2. Do not scale 7/9. Notes: `MU3.md`.

## Regression

`pnpm check` after the convention relabel: 461 passed, 3 skipped. Four claims still pass on Harbor in that suite.

Not re-run as corpus jobs: M3C 22/24 ≤30, 18/23 mid, 7/10 first 10 over 100. MD mean 98.8 with the PKG-01 caveat. MN held-out 125/2451. MU2 47/48. MSTAB, MI 100 (60/60 incidents, 10/10 rules), DET. Those stay the prior cells. This campaign did not claim a new value for them.

F23 still hours (one playground field). F29 still a week if kind comes from content-type.

## What this is not

Harbor is a reference environment, not a customer. Grain is a fixture. httpbin is a playground spec. Pagerduty is a local snapshot, not a customer. A confirmed GitHub finding is not a customer. GET only. No credential.
