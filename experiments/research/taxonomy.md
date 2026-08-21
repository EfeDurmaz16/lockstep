# Wild-drift taxonomy

Dataset: `experiments/research/incidents.json` (wd-001..wd-100).
Retrieved 2026-08-20. Public URLs only. No invented items.

Scoring is against the harness in `src/harness.ts` today: same scenario through live HTTP, generated TypeScript, generated Python. Compare is normalized JSON bodies. HTTP is the oracle.

## Headline number (keep this)

**wd-001..070, unfiltered (depth 2026-08-21): Yes 30 (43%). Partial 21 (30%). No 19 (27%).**

Campaign G9 closed at 14 / 22 / 34. Depth D1-D6 flipped spec-vs-wire, surface lag, types-only debt, query/header equality, pagination walks, and reference SSE. Every new yes cites a repro. Do not blend pass 3 (wd-071..100) into this headline.

## Counts by taxonomy (all 100)

| Taxonomy | Count | Share of 100 |
| --- | ---: | ---: |
| schema | 33 | 33% |
| deserialization | 17 | 17% |
| generated_code | 15 | 15% |
| serialization | 14 | 14% |
| version | 8 | 8% |
| transport | 6 | 6% |
| docs | 3 | 3% |
| pagination | 2 | 2% |
| semantic | 1 | 1% |
| behavior | 1 | 1% |
| auth | 0 | 0% |
| error | 0 | 0% |
| **Total** | **100** | **100%** |

Schema is still the biggest bucket. Most of those are type files or OpenAPI required/nullable/enum lies, not body mismatches.

## Detect today

| Set | Yes | Partial | No |
| --- | ---: | ---: | ---: |
| Unfiltered 70 (headline) | 14 (20%) | 22 (31%) | 34 (49%) |
| Pass 3 filtered 30 | 19 | 11 | 0 |
| Union 100 (do not market) | 33 | 33 | 34 |

Do not round the 70-case rates up. More than half of the unfiltered set are honest misses.

**Yes (33 in the union).** Most are "if that third-party generated client is the harness input". wd-069, wd-012, wd-041, and wd-043 have Lockstep-native HTTP repros:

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
| wd-069 | Square catalog first-match drops variant fields |
| wd-012 | ActionSearchSource Literal url vs live type=api |
| wd-041 | usage typed non-null, live GET is null |
| wd-043 | Discount type dropped coupon, live GET still has it |
| wd-071 | openapi-generator Python extra fields `ApiAttributeError` |
| wd-072 | typescript-fetch oneOf `number\|string` `ToJSON` `{}` |
| wd-073 | typescript-fetch `ToJSON` drops discriminator |
| wd-074 | openapi-generator Python string stays quoted |
| wd-075 | openapi-generator Python `format:uuid` throw |
| wd-076 | openapi-generator Python `List[...].from_dict` |
| wd-077 | openapi-generator Python omit becomes `null` |
| wd-078 | openapi-generator Python anyOf `.items()` on int |
| wd-079 | typescript-fetch enum oneOf bitwise `ToJSON` |
| wd-080 | typescript-fetch oneOf `toISOString` on every variant |
| wd-081 | openapi-generator Python unused discriminator |
| wd-082 | python-nextgen 2D arrays `from_dict` on list |
| wd-083 | openapi-generator Python `AnyOf` `NameError` |
| wd-084 | openapi-generator Python map props dropped |
| wd-085 | Kiota TS derived fields in `additionalProperties` |
| wd-086 | Kiota TS primitive-collection union as objects |
| wd-087 | Kiota Python `from __future__` `SyntaxError` |
| wd-088 | hey-api `stripEmptySlots` drops `[]` |
| wd-089 | Speakeasy Python `__SPEAKEASY_UNSET__` |

Lockstep's own thin TS/Python clients would not have emitted those bugs. The one clean Yes that is "Python is dead" is still wd-005.

**Partial (33 in the union).** Need a stale published package, a compile/import gate, request-body compare, or a required-field throw on TS only.

Pass 3 product-shaped Partials: Plaid `redacted_at` (wd-090), Square Bookings (wd-091), GitHub `has_discussions` / `has_downloads` (wd-092, wd-093), Vercel Zod / path (wd-094..096), Kubernetes `event_time` (wd-097), DigitalOcean pydo (wd-098, wd-099), Anthropic `caller` (wd-100).

**No (37).** Types-only, missing-from-spec paths, headers, webhooks, streaming, Go/Java/.NET, pagination helpers, ergonomics. wd-069 left this list after the catalog union repro.

## Highest-leverage missing capability

**Run a published or third-party-generated client as a harness surface, and compare request encoding plus response parse, not only Lockstep-generated TS/Python from the same IR.**

That single change turns most of the Yes list into a product claim you can stand behind, and it turns many Partials (stale Stripe/Plaid/Hopx/Socket/Twilio/Vercel/DigitalOcean packages) into Yes.

Next capabilities, in order:

1. **Request-body and query-string compare** (null drop, enum name, Set `{}`, explode, defaults like embeddings `base64`, output-only field stripping).
2. **Required / enum / nullable validation on every surface**, including Python, not only `validateValue` on TS.
3. **Method-presence table**: IR operations vs methods on a published package.
4. **Spec-vs-live path discovery** (Directus, APIContext). This is a different product.

Streaming, webhooks, headers, and extra languages catch real tickets. They are not the first gap. The first gap is "we only test clients we just generated from the same spec."

## What Lockstep should not claim

Do not tell a buyer we would have caught:

- Directus missing paths or 204 vs 200 (wd-001).
- stripe-go v2 lag, Stripe CLI/Shell v2, or Stripe CLI vs Stripe.net versions (wd-002, wd-003, wd-004).
- Octokit package skew or `pulls.update` typed as `never` (wd-013, wd-049).
- OpenAI `logprobs`, `in-memory`, streaming `name`, or Realtime events (wd-011, wd-018, wd-039, wd-040, wd-063, wd-067).
- APIContext "30% of specs drift" as a Lockstep result (wd-016).
- Types-only model GA lag that is only a missing Literal (`gpt-image-2`). Discount.coupon and usage-null are now types-vs-wire yes.
- Pagination helpers (Letta, stripe-go List).
- Header and webhook bugs.

The Widget demo (typed client vs wire) is real. In this set it is usually **No** or **Partial**, because the wild cases were streams, types, or published packages we do not run.

## Notes on empty taxonomies

`auth` and `error` are empty on purpose. Several tickets mention 401 or 400, but the drift was a schema or serialize bug, not an auth implementation. Do not relabel them to fill the table.
