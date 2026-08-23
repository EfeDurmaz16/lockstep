# Scale campaign report

Law: `docs/scale-campaign-prompt.md`. Size may be a proxy for OpenAPI features. That was tested before any fix.

## M3CFULL

31/51 on the first full-band run (`s1.json`). 38/51 after the largest generator fix (`s4.json`). Cannot-run 0. Denominator is every corpus spec with more than 100 operations.

The old 7/10 cell was the first ten of those 51 in corpus-index order. On the S1 runner that sample is 6/10 (cloudflare failed TypeScript compile). After S4 the same ten are 8/10 (digitalocean, digitalocean-split, and gitea still fail; cloudflare now passes). 7/10 was a sample. It is not the band.

## MCLASS

Published before any fix in `CLASS.md`.

| When | Generator | Harness | Spec | Pass |
| --- | ---: | ---: | ---: | ---: |
| S1 / S2 | 14 | 6 | 0 | 31 |
| S4 | 5 | 8 | 0 | 38 |

The generator column is the only product column. S4 moved seven kits from compile-fail to four-claim pass. github and zoom left the generator column because they now compile and fail in the harness adapter. That is not counted as a product gain.

Largest S2 cluster: G-interface-union (11). Cause: a named TypeScript type that starts with `{` but continues as a union was emitted as `export interface`.

## MFEAT

Features explain the product misses better than size, with a caveat. Closest declared axis: `oneof_anyof_response` generator-fail 11/28 present vs 3/23 absent. Size 601+ is 6/12 vs 3/26 in 101-300, but posthog (1945), gitlab (1752), and kubernetes (1190) passed. digitalocean-split failed the union emission with the response-oneOf axis absent. No axis was added after seeing that. n=51. Page: `FEATURES.md`.

The sentence "we are weak on large specs" is the wrong sentence. The finite list is union-typed named TypeScript types (fixed), Python names that do not exist (pagerduty `op_0`, square `AppFeeAllocation`), Gitea `access_token` colliding with a resource, and DigitalOcean Python path encoding.

## MCOST

Page: `MCOST.md`. Cloudflare 3334 operations: generate 8.3 s, check 105 s, wall 115 s, peak RSS 1.9 GB, four claims pass. Highest remasure RSS: stripe 2.1 GB. No exhaustion. Working limit: usable through at least 3334 operations on this machine. No smaller cutoff.

## What was fixed

| Commit column | What |
| --- | --- |
| generator | `isPureObjectType`: `export interface` only when the type is a single object literal. Test: `test/union-interface.test.ts`. Re-run: the 11 cluster specs, then all 51. |
| harness | none in this campaign |

## Regression sweep

`pnpm check` green after the generator change. Four claims on Harbor remain in `test/check.test.ts`. MD, MN, MU2, MSTAB, MI, and DET were not retuned. Held numbers in `CAMPAIGN.md` still stand: MD 86.9, MN held-out agree > 39, mapped MU2 47/48, MSTAB 100% with lockfile, MI 60/60 incidents, DET pass. This campaign did not re-score those panels.

## Customer sentence

A customer with a ~300 operation spec can expect generate plus the four-claim check to finish in tens of seconds and under 1 GB RSS on this machine, and to pass when the spec does not hit the remaining named generator defects (undefined Python names, Gitea `access_token`, DigitalOcean path encoding). Intercom (231), WorkOS (217), and Confluence (130) passed. That is not a promise about a published vendor SDK, and it is not a promise about our harness cases (pagination null, unlabeled examples, seed-example, adapter lookup, missing content-type).
