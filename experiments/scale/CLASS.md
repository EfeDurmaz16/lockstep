# S2 classification (before any fix)

Published before S4. The generator column is the only one that describes the product.

M3CFULL is 31/51. Twenty specs failed. None were dropped.

## Counts

| Column | n | What it is |
| --- | ---: | --- |
| generator | 14 | the folder a customer receives |
| harness | 6 | our runner, reference server, docs runner, or published-adapter path |
| spec | 0 | the OpenAPI document itself |

14 + 6 + 0 = 20.

## Generator clusters

| Cluster | n | Cause |
| --- | ---: | --- |
| G-interface-union | 11 | A named TypeScript type that starts with `{` but continues as a union is emitted as `export interface`, which is invalid. Symptom: `Expression expected.` |
| G-python-name | 2 | Generated Python imports a name that does not exist (`op_0`, `AppFeeAllocation`) |
| G-param-collision | 1 | Gitea Python sends `access_token` as a resource namespace in the query string |

Largest cluster is G-interface-union. That is the S4 target.

Confirmed on generated `sdk.ts` (not only the lab error string) for confluence, workos, vercel, zoom, digitalocean, zendesk, github, intercom, okta, and cloudflare. digitalocean-split is the same generated TypeScript as digitalocean.

## Harness clusters

| Cluster | n | Why harness |
| --- | ---: | --- |
| H-published-adapter | 1 | incident-io claim 1: `published client did not execute: no adapter`. Empty/missing adapter is harness by construction |
| H-pagination-null | 1 | buttondown: reference `next`/`previous` is null; checker expected a union |
| H-unlabeled-examples | 1 | hetzner claim 4: docs runner skips unlabeled fences and records those skips as fail. Claims 1-3 passed |
| H-seed-example | 1 | mastodon: GET after create returned the spec example (`example-phrase`), not the created value |
| H-pagination-dup | 1 | polar: reference page 2 reused `id_1`, `id_2` |
| H-content-type | 1 | stripe search: all three generated clients saw `content-type` absent. That is the reference response |

A harness fix is worth making. It is not a product gain.

## Rows

| Spec | Ops | Column | Cluster | First claim | Evidence |
| --- | ---: | --- | --- | --- | --- |
| buttondown | 133 | harness | H-pagination-null | 1 | `$.next` / `$.previous`: expected union, observed null |
| cloudflare | 3334 | generator | G-interface-union | 1 | `} \| access_saas_props \| ...` after an interface body |
| confluence | 130 | generator | G-interface-union | 1 | `export interface ... { ... } \| Array<ContentRestrictionUpdate>` |
| digitalocean | 659 | generator | G-interface-union | 1 | `} \| {` after an interface body |
| digitalocean-split | 659 | generator | G-interface-union | 1 | same as digitalocean |
| gitea | 535 | generator | G-param-collision | 1 | extra `access_token` query; missing-user saw a namespace object |
| github | 1220 | generator | G-interface-union | 1 | `export interface ... { ... } \| null` |
| hetzner | 189 | harness | H-unlabeled-examples | 4 | unlabeled example was skipped |
| incident-io | 216 | harness | H-published-adapter | 1 | no adapter for Custom Fields V1#Create |
| intercom | 231 | generator | G-interface-union | 1 | `} \| { type: "source"; ... }` |
| mastodon | 127 | harness | H-seed-example | 1 | phrase expected `phrase_1`, observed `example-phrase` |
| okta | 734 | generator | G-interface-union | 1 | `} \| { passCode?: UserFactorPassCode; ... }` |
| pagerduty | 465 | generator | G-python-name | 1 | `NameError: name 'op_0' is not defined` |
| polar | 186 | harness | H-pagination-dup | 1 | pagination: duplicate ids id_1, id_2 |
| square | 334 | generator | G-python-name | 1 | `NameError: name 'AppFeeAllocation' is not defined` |
| stripe | 621 | harness | H-content-type | 1 | content-type expected application/json, observed absent |
| vercel | 396 | generator | G-interface-union | 1 | `} \| { name: string; ... }` |
| workos | 217 | generator | G-interface-union | 1 | `} \| { resource_id: string; ... }` |
| zendesk | 629 | generator | G-interface-union | 1 | `} \| {` after an interface body |
| zoom | 373 | generator | G-interface-union | 1 | Expression expected, then `,` expected inside the union object |

## What this is not

31/51 is not 70% product quality. Six of the twenty misses are our harness. Eleven of the fourteen product misses are one TypeScript emission rule.
