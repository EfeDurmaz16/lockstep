# Wild-drift taxonomy

Dataset: `experiments/research/incidents.json` (70 incidents, wd-001..wd-070).
Retrieved 2026-08-20. Public URLs only. No invented items.

Scoring is against the harness in `src/harness.ts` today: same scenario through live HTTP, generated TypeScript, generated Python. Compare is normalized JSON bodies. HTTP is the oracle.

## Counts by taxonomy

| Taxonomy | Count | Share |
| --- | ---: | ---: |
| schema | 25 | 36% |
| generated_code | 12 | 17% |
| version | 8 | 11% |
| serialization | 7 | 10% |
| deserialization | 7 | 10% |
| transport | 4 | 6% |
| docs | 3 | 4% |
| pagination | 2 | 3% |
| semantic | 1 | 1% |
| behavior | 1 | 1% |
| auth | 0 | 0% |
| error | 0 | 0% |
| **Total** | **70** | **100%** |

Schema is the biggest bucket. Most of those are type files or OpenAPI required/nullable/enum lies, not body mismatches.

## Detect today

| Verdict | Count | Share |
| --- | ---: | ---: |
| yes | 10 | 14% |
| partial | 22 | 31% |
| no | 38 | 54% |

Do not round this up. More than half are honest misses.

**Yes (10).** All but one are "if that third-party generated client is the harness input":

| ID | Incident |
| --- | --- |
| wd-005 | openapi-generator Python urllib3 crash |
| wd-021 | Kiota Python enum members are tuples |
| wd-024 | Kiota TS nested union deser |
| wd-033 | openapi-generator Python enum name vs value |
| wd-034 | openapi-generator Python drops nulls |
| wd-035 | typescript-fetch Set becomes `{}` |
| wd-036 | typescript-fetch matrix path `[object Object]` |
| wd-037 | openapi-generator Python oneOf multiple matches |
| wd-038 | hey-api class SDK drops nested operationIds |
| wd-060 | openapi-generator Python allOf discriminator lookup |

Lockstep's own thin TS/Python clients would not have emitted those bugs. The one clean Yes that is "Python is dead" is still wd-005.

**Partial (22).** Need a stale published package, a compile/import gate, request-body compare, or a required-field throw on TS only. Examples: Twilio async JSON (wd-020), Plaid `area_code` (wd-027), Hopx/Socket/Scope3 missing endpoints (wd-015, wd-056, wd-057), GitHub `verified_at` required (wd-023).

**No (38).** Types-only, missing-from-spec paths, headers, webhooks, streaming, Go/Java/.NET, pagination helpers, ergonomics.

## Highest-leverage missing capability

**Run a published or third-party-generated client as a harness surface, and compare request encoding plus response parse, not only Lockstep-generated TS/Python from the same IR.**

That single change turns most of the Yes list into a product claim you can stand behind, and it turns many Partials (stale Stripe/Plaid/Hopx/Socket/Twilio packages) into Yes.

Next capabilities, in order:

1. **Request-body and query-string compare** (null drop, enum name, Set `{}`, explode, defaults like embeddings `base64`).
2. **Required / enum / nullable validation on every surface**, including Python, not only `validateValue` on TS.
3. **Method-presence table**: IR operations vs methods on a published package.
4. **Spec-vs-live path discovery** (Directus, APIContext). This is a different product.

Streaming, webhooks, headers, and extra languages catch real tickets. They are not the first gap. The first gap is "we only test clients we just generated from the same spec."

## What Lockstep should not claim

Do not tell a buyer we would have caught:

- Directus missing paths or 204 vs 200 (wd-001).
- stripe-go v2 lag, Stripe CLI/Shell v2, or Stripe CLI vs Stripe.net versions (wd-002, wd-003, wd-004).
- Octokit package skew or `pulls.update` typed as `never` (wd-013, wd-049).
- OpenAI `logprobs`, `ActionSearchSource`, `in-memory`, streaming `name`, or Realtime events (wd-011, wd-012, wd-018, wd-039, wd-040, wd-063, wd-067).
- APIContext "30% of specs drift" as a Lockstep result (wd-016).
- Types-only model GA lag (`gpt-image-2`, Discount.coupon, usage null).
- Pagination helpers (Letta, stripe-go List).
- Header and webhook bugs.

The Widget demo (typed client vs wire) is real. In this set it is usually **No** or **Partial**, because the wild cases were streams, types, or published packages we do not run.

## Notes on empty taxonomies

`auth` and `error` are empty on purpose. Several tickets mention 401 or 400, but the drift was a schema or serialize bug, not an auth implementation. Do not relabel them to fill the table.
