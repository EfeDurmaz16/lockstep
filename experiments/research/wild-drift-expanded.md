# Wild SDK / API drift (expanded)

Retrieved 2026-08-20. Public issues, PRs, changelogs, and HN threads only. No invented incidents.

Machine-readable dataset: `incidents.json` (wd-001..wd-070).
Original 16 notes: `wild-drift.md`.
Rollup: `taxonomy.md`.

Question for each case: would Lockstep's **current** harness have caught it? The harness is `src/harness.ts` today.

## What the harness actually does

It runs the same scenario through live HTTP, the generated TypeScript client, and the generated Python client. It compares normalized JSON bodies. HTTP is the oracle.

It can see:

- A client that throws while HTTP succeeds (or the reverse).
- A field that is a string on HTTP and `null` (or a different value) on a client.
- An import or runtime crash in Python (`runPython` treats a non-zero process as every step failed).
- A missing required field on TS only (`validateValue` after `runTs`).

It cannot see:

- Endpoints missing from the OpenAPI file. The IR is built from the spec.
- Compile-time TypeScript or Pydantic types, if runtime JSON still matches.
- Status codes when both sides are ok (200 vs 204).
- Headers, query encoding, form/multipart, webhooks, streaming, auth tokens.
- CLI or MCP execution.
- Go, Java, .NET.
- Ergonomics.
- Stale **published** packages. Same-generation clients cannot miss a method the IR just emitted.

Verdicts: **yes** / **partial** / **no**. Scoring is harsh. See `wild-drift.md` for the table.

## Scoreboard

**70 incidents. Yes: 10. Partial: 22. No: 38.**

New rows start at wd-017 (54 added). wd-001..016 match the original notes.

| ID | Incident | Detect? |
| --- | --- | --- |
| wd-001 | Directus missing paths / wrong 204 | no |
| wd-002 | stripe-go v2 Event Destinations | no |
| wd-003 | Stripe CLI / Shell v2 lag | no |
| wd-004 | Stripe CLI vs Stripe.net API version | no |
| wd-005 | openapi-generator Python urllib3 crash | yes |
| wd-006 | YouTrack circular import / ignored token | partial |
| wd-007 | Simplisafe TS compile / `_delete` | no |
| wd-008 | typescript-fetch wrong Promise types | no |
| wd-009 | HN: generated code does not compile | no |
| wd-010 | Plaid verbose generated enums | no |
| wd-011 | openai-python required `logprobs` | no |
| wd-012 | openai-python `ActionSearchSource` types | no |
| wd-013 | Octokit OpenAPI package skew | no |
| wd-014 | Vercel AI SDK Azure URL | partial |
| wd-015 | Hopx missing spec endpoints | partial |
| wd-016 | APIContext spec vs HTTP | no |
| wd-017 | openai-python required `cache_write_tokens` | partial |
| wd-018 | `prompt_cache_retention` `in-memory` vs `in_memory` | no |
| wd-019 | gpt-image-2 webp metadata, PNG bytes | no |
| wd-020 | Twilio async client form-encodes JSON | partial |
| wd-021 | Kiota Python enum tuples | yes |
| wd-022 | stripe-python serialize drops nested resources | partial |
| wd-023 | GitHub `verified_at` required but omitted | partial |
| wd-024 | Kiota TS nested union deser | yes |
| wd-025 | OpenAI `McpCall.status` rejected on input | partial |
| wd-026 | `FunctionCallOutput` string-only type | no |
| wd-027 | Plaid `area_code` deser crash | partial |
| wd-028 | Anthropic compaction `encrypted_content` 400 | partial |
| wd-029 | Embeddings default `base64` vs docs `float` | partial |
| wd-030 | stripe-node missing `fundingInstructions` | partial |
| wd-031 | Plaid empty `predicted_next_date` | partial |
| wd-032 | Docker swagger durations not int64 | no |
| wd-033 | openapi-generator enum name vs value | yes |
| wd-034 | openapi-generator Python drops nulls | yes |
| wd-035 | typescript-fetch `Set` becomes `{}` | yes |
| wd-036 | typescript-fetch matrix path `[object Object]` | yes |
| wd-037 | openapi-generator oneOf multiple matches | yes |
| wd-038 | hey-api class SDK drops nested operationIds | yes |
| wd-039 | Responses stream event missing `name` | no |
| wd-040 | openai-java Realtime `name` missing from spec | no |
| wd-041 | OpenAI `usage` null vs non-null type | no |
| wd-042 | openai-node `mcp_call` type | no |
| wd-043 | stripe-node Discount missing `coupon` | no |
| wd-044 | stripe-go List pagination properties | no |
| wd-045 | stripe-go `LatestInvoice` webhook type | no |
| wd-046 | Kubernetes `to_dict` ignores `attribute_map` | partial |
| wd-047 | GitHub `target_url` required but omitted | partial |
| wd-048 | GitHub audit log schema wrong | no |
| wd-049 | Octokit `pulls.update` typed as `never` | no |
| wd-050 | Letta async pagination duplicates | no |
| wd-051 | `ImageModel` missing `gpt-image-2` | no |
| wd-052 | Anthropic `transform_schema` on `{type:[string,null]}` | partial |
| wd-053 | Kiota TS missing import | partial |
| wd-054 | Kiota drops query `explode` | no |
| wd-055 | Kiota required fields generated optional | no |
| wd-056 | Socket SDK 4.1.0 missing-endpoint parity | partial |
| wd-057 | Scope3 SDK sync adds missing buyer endpoints | partial |
| wd-058 | OpenAI `FileCitation.quote` removed | no |
| wd-059 | Plaid `GenericCountryCode` class vanished | partial |
| wd-060 | openapi-generator allOf discriminator lookup | yes |
| wd-061 | typescript-fetch `format:date` drift | partial |
| wd-062 | openai-node prompt cache hyphen | no |
| wd-063 | RealtimeResponseStatus models incomplete | no |
| wd-064 | GitHub PR label `description` null | no |
| wd-065 | Vercel AI SDK rate-limit headers | no |
| wd-066 | GitHub git-tree has no required fields | no |
| wd-067 | openai-python realtime transcript type | no |
| wd-068 | openapi-generator pagination `$ref` as models | partial |
| wd-069 | Square catalog.list mixed classes | no |
| wd-070 | HN: generators erase generics | no |

## New incidents (wd-017+)

### wd-017. openai-python required `cache_write_tokens`

- **URL:** https://github.com/openai/openai-python/issues/3480
- **Date:** 2026-07-09
- **What:** 2.45.0 made `cache_write_tokens` required on `InputTokensDetails`. Agents SDK and Gemini-compatible payloads only sent `cached_tokens`. Pydantic raised `Field required`.
- **Detect?** **Partial.** Published typed SDK throws. We do not run `openai` from PyPI.

### wd-018. `in-memory` vs `in_memory`

- **URL:** https://github.com/openai/openai-python/issues/2883
- **Date:** 2026-02-22
- **What:** Types said `in-memory`. Live API returns 400. Underscore works. Same bug in openai-node #1756 (wd-062).
- **Detect?** **No.** Types-only. IR from a correct spec would send the underscore on every surface.

### wd-019. webp advertised, PNG returned

- **URL:** https://github.com/openai/openai-node/issues/1850
- **Date:** 2026-04-28
- **What:** `output_format: "webp"` for `gpt-image-2` came back as PNG bytes. Response metadata still said webp. Staff reproduced with `fetch`. Later the API returned real WebP.
- **Detect?** **No.** HTTP and SDK see the same JSON.

### wd-020. Twilio async JSON body

- **URL:** https://github.com/twilio/twilio-python/issues/932
- **Date:** 2026-06-29
- **What:** Sync client JSON-encodes `application/json`. Async client form-encodes the dict and still sends that content type. v2 Channels Senders update: async 400, sync 200.
- **Detect?** **Partial.** Published async client only.

### wd-021. Kiota Python enum tuples

- **URL:** https://github.com/microsoft/kiota/issues/7811
- **Date:** 2026-06-19
- **What:** Generator emitted `Red = "red",` which is a tuple. Every enum deserialized to `None`.
- **Detect?** **Yes** if that Python package is the input. HTTP has `"red"`. Client has `null`.

### wd-022. Stripe serialize drops nested resources

- **URL:** https://github.com/stripe/stripe-python/issues/1559
- **Date:** 2025-08-29
- **What:** `serialize()` skipped nested `APIResource` values. `customer.save()` after assigning a PaymentMethod object silently omitted the field.
- **Detect?** **Partial.** Published mutate/save path. We compare response JSON of generated clients.

### wd-023. GitHub `verified_at` required

- **URL:** https://github.com/github/rest-api-description/issues/4995
- **Date:** 2025-06-29
- **What:** Spec required `verified_at`. Unsigned commit payloads omit it. Pydantic clients fail.
- **Detect?** **Partial.** `validateValue` on TS can throw if IR marks the field required. Python thin client would not.

### wd-024. Kiota nested discriminated unions

- **URL:** https://github.com/microsoft/kiota/issues/6615
- **Date:** 2025-06-03
- **What:** Nested arrays of polymorphic types were deserialized as one variant, then the other. Discriminator ignored. Text questions lost `questionType`. C# was fine.
- **Detect?** **Yes** if that TS client is the input. Parsed objects lose fields HTTP still has.

### wd-025. `McpCall.status` round-trip 400

- **URL:** https://github.com/openai/openai-python/issues/2670
- **Date:** 2025-09-29
- **What:** Responses output included `status` on `mcp_call`. Sending the object back as input: `Unknown parameter: input[2].status`. Strip status, call works.
- **Detect?** **Partial.** We do not feed response objects into the next request.

### wd-026. `FunctionCallOutput` string only

- **URL:** https://github.com/openai/openai-python/issues/2668
- **Date:** 2025-09-26
- **What:** Docs allow string or list. Python type was string. Later fixed on main.
- **Detect?** **No.** Types-only.

### wd-027. Plaid `area_code`

- **URL:** https://github.com/plaid/plaid-python/issues/480
- **Date:** 2023-08-03
- **What:** Live KYC payload had `area_code`. Generated `KYCCheckPhoneSummary` in 11.6.0 did not. `ApiAttributeError` on deserialize. Fixed in 12.0.0.
- **Detect?** **Partial.** Published generated client.

### wd-028. Anthropic compaction extra field

- **URL:** https://github.com/anthropics/anthropic-sdk-python/issues/1828
- **Date:** 2026-08-14
- **What:** Types and docs said round-trip `encrypted_content`. Live API: 400 extra input. Stainless-generated param type.
- **Detect?** **Partial.** Published types vs live 400. No round-trip in the harness.

### wd-029. Embeddings default `base64`

- **URL:** https://github.com/openai/openai-python/issues/1490
- **Date:** 2024-06-19
- **What:** Spec and docs default `encoding_format` to `float`. Python SDK sent `base64` when numpy was installed. Proxies later rejected that default.
- **Detect?** **Partial.** Published SDK injects a default Lockstep HTTP would not send.

### wd-030. stripe-node `fundingInstructions`

- **URL:** https://github.com/stripe/stripe-node/issues/1499
- **Date:** 2022-08-03
- **What:** Docs showed Node snippets. SDK 9.x/10.x had no method. Staff: snippets were accidental, then reopened because they still wanted the API in SDKs.
- **Detect?** **Partial.** Stale published SDK. Spec-omitted paths stay invisible.

### wd-031. Plaid empty date string

- **URL:** https://github.com/plaid/plaid-python/issues/534
- **Date:** 2024-10-11
- **What:** `predicted_next_date: ""` failed generated date parse. `null` or omit worked. Staff fixed the server the same day.
- **Detect?** **Partial.** Published deser throw vs HTTP success.

### wd-032. Docker swagger int64

- **URL:** https://github.com/moby/moby/issues/39131
- **Date:** 2019-04-24
- **What:** HealthConfig durations were `integer` without `format: int64`. Generators emitted 32-bit fields. Live type is `time.Duration`.
- **Detect?** **No.** Types and other languages. JSON numbers that fit still match.

### wd-033. Enum name instead of value

- **URL:** https://github.com/OpenAPITools/openapi-generator/issues/18327
- **Date:** 2024-04
- **What:** Python 7.4.0 sent `NUMBER_0` instead of `0`. Fixed in 7.5.0.
- **Detect?** **Yes** if that client is the input.

### wd-034. Nulls dropped on PUT/PATCH

- **URL:** https://github.com/OpenAPITools/openapi-generator/issues/19067
- **Date:** 2024-07-03
- **What:** `model_dump(exclude_unset=True)` dropped `null`. Callers could not clear fields.
- **Detect?** **Yes** if that client is the input. HTTP keeps `null`. Responses can differ.

### wd-035. `Set` serializes as `{}`

- **URL:** https://github.com/OpenAPITools/openapi-generator/issues/18986
- **Date:** 2024-06-20
- **What:** `uniqueItems` became `Set<string>`. `JSON.stringify(Set)` is `{}`.
- **Detect?** **Yes** if that TS client is the input.

### wd-036. Matrix path `[object Object]`

- **URL:** https://github.com/OpenAPITools/openapi-generator/issues/16153
- **Date:** 2023-07-21
- **What:** `style: matrix` path params used `String(object)`. URL became `/hello[object Object]`.
- **Detect?** **Yes** if that TS client is the input. Wrong path vs HTTP.

### wd-037. oneOf multiple matches

- **URL:** https://github.com/OpenAPITools/openapi-generator/issues/17763
- **Date:** 2024-02-01
- **What:** Python tried every variant. Similar Product shapes both matched. `ValueError`. Still reported on 7.13.0.
- **Detect?** **Yes** if that client is the input. Python throws, HTTP succeeds.

### wd-038. hey-api nested operationIds

- **URL:** https://github.com/hey-api/openapi-ts/issues/2435
- **Date:** 2025-08-13
- **What:** Class SDKs collapsed `tenants.providers.list` into `providers.list`. The later method was omitted.
- **Detect?** **Yes** if that generator is the input and IR has both ops.

### wd-039 / wd-040. Missing `name` on function-call done

- **URLs:** https://github.com/openai/openai-python/issues/3472 and https://github.com/openai/openai-java/issues/683
- **Dates:** 2026-07-05, 2026-01-27
- **What:** Live stream event has `name`. Spec and generated models omit it. Python strict union fails. Java model incomplete.
- **Detect?** **No.** Streaming. Java.

### wd-041..wd-043. Types-only field misses

- **URLs:** openai-node #1402 (`usage` null), #1568 (`mcp_call`), stripe-node #2705 (`Discount.coupon`).
- **Detect?** **No.** Runtime JSON matches HTTP.

### wd-044 / wd-045. stripe-go pagination and webhooks

- **URLs:** https://github.com/stripe/stripe-go/issues/2168 and https://github.com/stripe/stripe-go/issues/1726
- **Detect?** **No.** Go. Pagination helpers. Webhooks.

### wd-046. Kubernetes `to_dict` snake_case

- **URL:** https://github.com/kubernetes-client/python/issues/1228
- **Date:** 2020-08-05
- **What:** `attribute_map` said `serviceName`. `to_dict()` emitted `service_name`. Apply YAML was wrong. Maintainer: generator bug.
- **Detect?** **Partial.** Published serialize path.

### wd-047. GitHub `target_url` required

- **URL:** https://github.com/github/rest-api-description/issues/1307
- **Date:** 2022-07-01
- **What:** Commit status schemas required `target_url` and `description`. Live objects omit them.
- **Detect?** **Partial.** Same TS `validateValue` accident as wd-023.

### wd-048 / wd-064 / wd-066. More GitHub schema tickets

- **URLs:** #5566 audit log, #5560 label description null, #3833 git-tree no required.
- **Detect?** **No.** Thin clients keep extra or null fields. Loose required does not fail compare.

### wd-049. Octokit `pulls.update` is `never`

- **URL:** https://github.com/octokit/octokit.js/issues/2445
- **Date:** 2023-05-05
- **Detect?** **No.** Types. No type-check step.

### wd-050. Letta pagination duplicates

- **URL:** https://github.com/letta-ai/letta-python/issues/63
- **Date:** 2025-12-18
- **What:** SDK `after=` assumed ascending. Server defaulted to descending. 6 blocks became 21 items.
- **Detect?** **No.** We do not walk cursors.

### wd-051. `gpt-image-2` missing from Literal

- **URL:** https://github.com/openai/openai-python/issues/3114
- **Date:** 2026-04-23
- **Detect?** **No.** Types-only.

### wd-052. Anthropic `transform_schema`

- **URL:** https://github.com/anthropics/anthropic-sdk-python/issues/1764
- **Date:** 2026-07-16
- **What:** `{ "type": ["string", "null"] }` raised `AssertionError` inside the SDK helper.
- **Detect?** **Partial.** Published preprocessing throw.

### wd-053. Kiota missing import

- **URL:** https://github.com/microsoft/kiota/issues/6884
- **Date:** 2025-09-04
- **Detect?** **Partial.** Load/import crash if that TS is the input. We transpile without type-check.

### wd-054 / wd-055. Kiota explode and nullable

- **URLs:** https://github.com/microsoft/kiota/issues/8031 and https://github.com/microsoft/kiota/issues/3911
- **Detect?** **No.** Query encoding and types.

### wd-056. Socket SDK missing endpoints

- **URL:** https://github.com/SocketDev/socket-sdk-js/blob/main/CHANGELOG.md
- **Date:** 2026-07-25
- **What:** v4.1.0: "add missing Socket API endpoints for SDK parity." Earlier releases keep syncing OpenAPI types after the fact.
- **Detect?** **Partial.** Stale published SDK.

### wd-057. Scope3 spec sync

- **URL:** https://github.com/scope3data/agentic-client/commit/e26b97bc5d4eb1803831470c0e1ef021b4a04e79
- **Date:** 2026-05-27
- **What:** v3.0.0 regenerated buyer schemas from the live spec and added missing buyer endpoints.
- **Detect?** **Partial.** Same stale-package shape as Hopx and Socket.

### wd-058. `FileCitation.quote`

- **URL:** https://github.com/openai/openai-python/issues/1498
- **Date:** 2024-06-21
- **What:** Spec dropped `quote`. SDKs followed. Callers still read `.quote`.
- **Detect?** **No.** Attribute on a typed model.

### wd-059. Plaid `GenericCountryCode` vanished

- **URL:** https://github.com/plaid/plaid-python/issues/535
- **Date:** 2024-10-24
- **What:** A Ruby-generator workaround removed `minLength`. Python then treated the enum as a string and broke callers still constructing the old class. Accidental breaking change.
- **Detect?** **Partial.** Published version skew.

### wd-060. allOf discriminator lookup

- **URL:** https://github.com/OpenAPITools/openapi-generator/issues/18495
- **Date:** 2024-04-25
- **What:** Generated code compared the discriminator to `PrimitiveString` instead of mapping key `string`. Live payload raised `ValueError`.
- **Detect?** **Yes** if that Python is the input.

### wd-061. `format: date` template drift

- **URL:** https://github.com/OpenAPITools/openapi-generator/issues/24636
- **Date:** 2026-08
- **What:** Four templates converted dates differently. Form params used `Date.toString()`. West-of-UTC display shifted a day.
- **Detect?** **Partial.** Request date strings can differ. Form encoding is out of scope.

### wd-065. Rate-limit headers

- **URL:** https://github.com/vercel/ai/issues/7247
- **Date:** 2025-07-12
- **Detect?** **No.** Headers.

### wd-068. Pagination `$ref` as models

- **URL:** https://github.com/OpenAPITools/openapi-generator/issues/16951
- **Date:** 2023-11
- **What:** `$ref` to `paginationDetails.properties.next` became a fake `Next` model. `Next.from_dict` on a string fails.
- **Detect?** **Partial.** Import/parse throw if that client is the input.

### wd-069. Square catalog classes

- **URL:** https://github.com/square/square-python-sdk/issues/149
- **Date:** 2025-04-29
- **Detect?** **No.** Class identity. JSON can still match.

### wd-070. Generics erased

- **URL:** https://news.ycombinator.com/item?id=47578665
- **Date:** 2026-04
- **What:** `ServiceResponse<T>` becomes one concrete DTO per T. OpenAPI describes schemas, not type systems.
- **Detect?** **No.** Taste and types.

## What this adds to the original 16

The first pass found one clean Yes: a generator that cannot call anything. This pass finds more Yes, and they cluster.

They are almost all **generator runtime bugs** (enum tuples, null drop, `Set` `{}`, wrong path, oneOf throw, dropped methods). They fire only if that generator's output is the client under test.

The new Partials are the product-shaped cases: published Stripe/Plaid/Twilio/Anthropic/OpenAI/Socket/Scope3 packages that lag or over-validate the wire.

The No pile is still the majority. Types, streams, other languages, missing spec paths.

Do not tell a buyer the current harness would have caught Directus, stripe-go, or OpenAI Realtime. It would not.

Do not tell a buyer we catch "SDK drift" in general. Today we catch **body mismatch or throw** on **TS/Python we generated from the same OpenAPI**. That is a thin slice of this dataset.
