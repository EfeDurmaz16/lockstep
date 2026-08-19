# Wild SDK / OpenAPI drift

Retrieved 2026-08-20. Public issues, HN threads, and first-party changelogs only. No invented incidents.

Question for each case: would Lockstep's **current** harness have caught it? The harness is the one in `src/harness.ts` today, not a future product.

## What the harness actually does

It runs the same scenario through live HTTP, the generated TypeScript client, and the generated Python client. It compares **normalized JSON bodies**. HTTP is the oracle.

It can see:

- A client that throws while HTTP succeeds (or the reverse).
- A field that is a string on HTTP and `null` (or a different value) on a client. This is the Widget email lie.
- An import or runtime crash in Python (`runPython` treats a non-zero process as every step failed).

It cannot see:

- Endpoints that are missing from the OpenAPI file. The IR is built from the spec. If the spec omits a path, no scenario calls it.
- Compile-time TypeScript or Pydantic types, if runtime JSON still matches.
- Status codes when both sides are "ok" (200 vs 204 both succeed).
- Headers, query encoding, form/multipart, webhooks, streaming, auth tokens.
- CLI or MCP. Those files are generated. They are not executed.
- Go, Java, .NET, or any language that is not TS or Python.
- Ergonomics (verbose wrappers, `_delete`, non-idiomatic URLs).
- Two clients generated from the **same** IR. Same generation cannot produce "Python is missing a method that TypeScript has" unless the generator itself is buggy. Stale **published** packages are a different test, and we do not run that test.

Verdicts:

| Verdict | Meaning |
| --- | --- |
| Yes | Current compare would fail if you ran that scenario. |
| Partial | Only if you add conditions we do not have (stale published SDK, non-stream JSON, compile step). |
| No | Honest miss. |

---

## Incidents

### 1. Directus spec vs live REST surface

- **Title:** Track OpenAPI spec drift for undocumented endpoints and missing methods
- **URL:** https://github.com/directus/directus/issues/27700
- **Date:** 2026-06-09 (still open as of 2026-08-12)
- **What drifted:** First-party audit of `@directus/specs` against `@directus/api`. Whole path families missing (`/dashboards`, `/panels`, `/notifications`, `/shares`, `/deployments`, extension registry). Methods missing on documented paths (`POST /users/register`, TFA generate/enable, `POST /files/import`, `GET /server/health`, `SEARCH` on 16+ collections). Status codes wrong: `/auth/logout` and `/utils/{collection}/export` respond 204, documented as 200.
- **Detect?** **No** for missing paths and missing methods. Those ops never enter the IR. **No** for 204 vs 200. Both are `ok`, empty bodies become `{}`, compare passes.

Related: https://github.com/directus/directus/issues/20972 (2024-01-05). Roles schema in the spec did not match the database fields. Same miss: extra or missing schema fields do not fail JSON-body compare when HTTP is the oracle.

### 2. Stripe Go lagged v2 Event Destinations

- **Title:** Add support for AWS partner eventbus "Event Destinations"
- **URL:** https://github.com/stripe/stripe-go/issues/1959
- **Date:** opened 2024-12-13. Staff reply 2024-12-16.
- **What drifted:** Event Destinations shipped in API version `2024-10-28.acacia`. A user asked for Go support. Stripe staff said the resource was in `v81.0.0`. A second user could not find it. Staff then wrote: "you are correct that the Go SDK does not have full v2 support yet, but you can use the Custom requests feature." Native v2 support landed later in [stripe-go v82.0.0](https://github.com/stripe/stripe-go/releases/tag/v82.0.0) (2025-04-01). Gap from public v2 API to first-class Go methods: months.
- **Detect?** **No.** Harness has no Go surface. Even with Go, a spec that only describes v1 would never schedule the v2 call.

### 3. Stripe CLI and Shell dropped or lagged v2

- **Title:** How API changes flow into Stripe's developer products
- **URL:** https://stripe.dev/blog/how-api-changes-flow-into-stripes-developer-products
- **Date:** 2026-06-15
- **What drifted:** After Stripe split v1 (OpenAPI / Ruby DSL) from v2 (protobuf DSL), "SDK and API Reference generators had to be duplicated. Preview support for v2 APIs in the CLI was shut down entirely because the maintenance burden was too high. Stripe Shell didn't support v2 APIs at all." Stripe also says keeping seven SDK languages, three release channels, CLI, explorer, and the API reference in sync is a "significant challenge."
- **Detect?** **No.** CLI is not executed. This is surface lag at Stripe scale, not a JSON-body mismatch on a generated TS/Python pair.

### 4. Stripe CLI webhook version vs Stripe.net

- **Title:** v1.19.2 doesn't use latest API version
- **URL:** https://github.com/stripe/stripe-cli/issues/1143
- **Date:** 2024-01-23 (still open 2024-09-11)
- **What drifted:** `stripe trigger checkout.session.completed` sent events pinned to `2022-11-15`. Stripe.net 43.11.0 expected `2023-10-16` and threw `StripeException` on `ConstructEvent`. CLI and language SDK were on different API versions. Objects "may be incorrectly deserialized" if you disable the check.
- **Detect?** **No.** Webhook envelopes, `Stripe-Version` headers, and .NET are outside the harness. We do not compare event payloads across CLI and an SDK.

### 5. OpenAPI Generator Python client could not call any endpoint

- **Title:** Generator produces unusable clients
- **URL:** https://github.com/OpenAPITools/openapi-generator/issues/20826
- **Date:** 2025-03-07 (closed 2025-03-17 after [PR 20845](https://github.com/OpenAPITools/openapi-generator/pull/20845))
- **What drifted:** A merged `ca_cert_data` change passed an unknown kwarg into urllib3 `PoolManager`. Corporate user: "The generated Python client is unable to call any endpoint." Fix was a urllib3 pin, not a spec change.
- **Detect?** **Yes**, if you pointed the harness at that generated Python package and a live HTTP server. HTTP would return JSON. Python would throw. Compare flags `ok` mismatch. This is a generator runtime bug, not spec drift. Lockstep would only see it if the **input client** was that generator's output. Our own thin `urllib` client would not have this bug.

### 6. OpenAPI Generator YouTrack client: circular import, then auth ignored

- **Title:** generator version > 7.0.0-beta generate broken code for youtrack
- **URL:** https://github.com/OpenAPITools/openapi-generator/issues/17910
- **Date:** 2024-02-20. Follow-ups 2024-02-21 and 2025-02-17.
- **What drifted:** Generated Python failed on import (`circular import` of `BaseBundle`). Author patched it. Then `access_token` in config was ignored ([#13686](https://github.com/OpenAPITools/openapi-generator/issues/13686)). "I patched the client, and it started working, but then it broke again on some API methods. So, I threw it out." A year later another user: 7.11.0 still circular-imports; 6.x breaks at runtime; Java compile errors; "I've also given up."
- **Detect?** **Partial.** Import crash: **Yes** (`python3` exits non-zero). Auth token ignored: **No**. HTTP and the client would both get 401, or HTTP (no auth header in `runHttp` either) would match. Method-specific breaks: **Yes** only if that method is in the scenario and Python errors while HTTP succeeds.

### 7. OpenAPI Generator TypeScript rejected for production (Simplisafe)

- **Title:** Limitations preventing mainstream use
- **URL:** https://github.com/OpenAPITools/openapi-generator/issues/22892
- **Date:** 2026-02-03
- **What drifted:** Production team listed compile-breaking duplicate method names, reserved-word `_delete`, and `.replace()` URL building. They refused the generator.
- **Detect?** **No** for style and reserved words. **Partial** for duplicate identifiers, and only if a compile or transpile step fails before `runTs`. We transpile with TypeScript `transpileModule` and do not type-check. Duplicates can still emit JS.

### 8. OpenAPI Generator typescript-fetch emitted wrong Promise types

- **Title:** [BUG][typescript-fetch] Generating incorrect types
- **URL:** https://github.com/OpenAPITools/openapi-generator/issues/3869
- **Date:** 2019-09-10 (open through at least 2022-06-01; 10 upvotes)
- **What drifted:** Generator dropped generic arguments on `Promise` for list/search endpoints from a live Kaizen spec. Runtime could still `fetch` and parse JSON. Types lied.
- **Detect?** **No.** Types are not compared. JSON bodies would match.

### 9. HN: generated clients often do not compile

- **Title:** OpenAPI v4 (Moonwalk) Proposal
- **URL:** https://news.ycombinator.com/item?id=36145131 (comment on https://news.ycombinator.com/item?id=36144674)
- **Date:** 2023-05-31
- **What drifted:** mbell: "Often there are a half dozen clients for each language, often they are simply broken (the generated code just straight up doesn't compile)." A later comment: generators crash or emit non-compiling code on recursive trees; teams add magic keywords and post-process.
- **Detect?** **No** as stated. Compile failure is not a JSON compare. A later import/runtime failure would be **Yes**.

Related: [Show HN: Stripe-quality API client libraries](https://news.ycombinator.com/item?id=32814004) (2022). Author of Libninja: "The existing openapi-generator templates create Rust libraries that don't even compile out of the box." **No.** No Rust surface.

Related: [Kiota thread](https://news.ycombinator.com/item?id=41248320) (2024-08-14). "ergonomics to be really poor." **No.** Taste, not bodies.

### 10. Plaid shipped a generated Python SDK users disliked

- **Title:** Plaid is now using OpenAPI to generate their SDKs (HN discussion)
- **URL:** https://news.ycombinator.com/item?id=28548688
- **Date:** 2021-09-16
- **What drifted:** scrollaway: instead of `DoSomething("US")` the generated client wants `DoSomething(SomePlaidCountry("US"))`. Plaid's author: "the generator we chose to use defaults to this behavior. We didn't find a better OpenAPI generator out there."
- **Detect?** **No.** Same HTTP JSON. Worse types and call shape. That is generator taste, not body drift.

### 11. openai-python required `logprobs` the wire omitted

- **Title:** Validation error for ResponseTextDeltaEvent after updating to 1.97.1
- **URL:** https://github.com/openai/openai-python/issues/2489
- **Date:** 2025-07-23 (PR [#2914](https://github.com/openai/openai-python/pull/2914) later made the field optional)
- **What drifted:** SDK types marked `logprobs` required. Streaming events from LiteLLM / non-OpenAI providers omitted it. Pydantic raised `Field required`. HTTP (or a raw parse) still had a usable delta. Same class of bug in [openai-agents-python#1227](https://github.com/openai/openai-agents-python/issues/1227) and [#1276](https://github.com/openai/openai-agents-python/issues/1276).
- **Detect?** **No** for the real incident. It is streaming SSE, which we do not run. If the same required-field lie hit a single JSON object: **Partial.** Python would throw, HTTP would parse. That is the Widget shape. We have not implemented stream compare.

### 12. openai-python `ActionSearchSource` types missed `type=api`

- **Title:** ActionSearchSource type definition incomplete
- **URL:** https://github.com/openai/openai-python/issues/2736
- **Date:** 2025-11-06 (still open 2026-04-19; labeled `openapi`)
- **What drifted:** Generated/hand-synced types said `type: Literal["url"]` and `url: str`. Live weather/sports/finance sources returned `type='api'`, `url=None`, `name='oai-weather'`. Reporter built the object at runtime and needed `# type: ignore`.
- **Detect?** **No.** Runtime JSON matched HTTP. The lie was in the type file. If Pydantic were strict on the literal, Python would throw and the verdict would flip to **Yes**. The ticket describes type-check failures, not a parse crash.

### 13. Octokit packages drifted from each other after an OpenAPI bump

- **Title:** @octokit/types@8.2.0 incompatible with @octokit/plugin-paginate-rest@5.0.1
- **URL:** https://github.com/octokit/plugin-paginate-rest.js/issues/498
- **Date:** 2023-01-20
- **What drifted:** GitHub OpenAPI updates regenerate `@octokit/types` and `@octokit/plugin-rest-endpoint-methods` on different clocks. Users got `TS2339` on paths like `PUT /organizations/{org}/codespaces/secrets/...` that existed in one package and not the other. Maintainer: packages "need to be kept in sync." Same class: [octokit/rest.js#290](https://github.com/octokit/rest.js/issues/290).
- **Detect?** **No.** Compile-time package skew. JSON compare never runs.

Ongoing changelog signal: [octokit/plugin-rest-endpoint-methods#842](https://github.com/octokit/plugin-rest-endpoint-methods.js/pull/842) (2025-12-09), bot PR titled "GitHub OpenAPI specifications changed" (+5803 / -3029). The pipeline exists because the spec moves. That is process, not a body bug.

### 14. Vercel AI SDK used legacy Azure OpenAI URLs

- **Title:** Azure OpenAI v1 Preview API Support - Endpoint URL Incompatibility
- **URL:** https://github.com/vercel/ai/issues/7372
- **Date:** 2025-07-17
- **What drifted:** Microsoft changed Azure chat/embeddings/responses paths (added `/openai/v1/...`, dropped deployment-id form). The SDK still called the old URLs. Users could not reach `api-version=preview` features.
- **Detect?** **Partial.** Only if the IR had the **new** path, HTTP used the IR, and you ran the **old published** SDK as the TS surface. Our harness generates TS from the same IR it uses for HTTP. Same-generation clients would both hit the new path. We do not test third-party published packages.

### 15. Hopx changelog: SDK was not at the OpenAPI surface

- **Title:** Hopx Python SDK 0.2.0 / 0.1.21 changelogs
- **URL:** https://github.com/hopx-ai/hopx/blob/main/CHANGELOG.md
- **Date:** dated 2025-11 (file writes `2025-15-11`; treat month as November 2025)
- **What drifted:** Maintainers claimed "95% Agent API OpenAPI spec compliance" and "Implement complete OpenAPI specification (v2025-10-21) compliance." They added missing endpoints (`DELETE /v1/templates/{id}`, `GET /health`) and response fields (`internet_access`, `live_mode`, `expires_at`, ...). That is a first-party admission the published SDK lagged the spec.
- **Detect?** **Partial.** If you ran the **old** SDK against HTTP using an IR that included those ops, Python `getattr` would fail and HTTP would succeed. **No** for Lockstep-generated clients from that same spec. They would emit the methods.

### 16. Industry measurement: specs do not match live APIs

- **Title:** API Drift: OpenAPI Specs in the Real World
- **URL:** https://apicontext.com/resources/api-drift-white-paper
- **Date:** 2024-08-01
- **What drifted:** APIContext hit "hundreds of production APIs" against their published descriptions. "Almost 30% of published APIs did not match the APIs in operational use." Also: 75% had at least one nonconformant endpoint; 25% matched on no tested endpoint; 89% of descriptions were stale 6+ months. This is spec vs HTTP, not SDK vs SDK.
- **Detect?** **No** as a class. Extra live fields stay in both HTTP and our thin clients. Missing-from-spec endpoints are never called. A live null in a spec-required string would fail `validateValue` on TS only. That is accidental, not a spec-vs-HTTP audit. APIContext already sells that audit.

Related pain report, not a single bug: [Ask HN: How do you catch OpenAPI drift before the UI breaks?](https://news.ycombinator.com/item?id=47245103) (about March 2026). Team loop: UI breaks, backend says spec is outdated, someone reads Devtools. Vacuum/oasdiff compare two specs. They wanted spec vs live traffic. **No** for Lockstep unless the broken field shows up as HTTP vs client JSON.

---

## False leads (looked like drift, were not)

| Item | Why dropped |
| --- | --- |
| [github/rest-api-description#2027](https://github.com/github/rest-api-description/issues/2027) (2023-01-05) | Reporter closed in 3 minutes: "was in wring subfolder of the spec." |
| [github/rest-api-description#3162](https://github.com/github/rest-api-description/issues/3162) (2023-11-09) | List-PRs vs get-PR field set. GitHub staff: list is a subset by design. Schema matched the list endpoint. |

---

## Scoreboard

| # | Incident | Detect? |
| --- | --- | --- |
| 1 | Directus missing paths / wrong 204 | No |
| 2 | stripe-go v2 Event Destinations | No |
| 3 | Stripe CLI / Shell v2 lag | No |
| 4 | Stripe CLI vs Stripe.net API version | No |
| 5 | openapi-generator Python urllib3 crash | Yes (if that client is the input) |
| 6 | YouTrack circular import / ignored token | Partial |
| 7 | Simplisafe TS compile / `_delete` | No |
| 8 | typescript-fetch wrong Promise types | No |
| 9 | HN: generated code does not compile | No |
| 10 | Plaid verbose generated enums | No |
| 11 | openai-python required `logprobs` | No (streaming) |
| 12 | openai-python `ActionSearchSource` types | No |
| 13 | Octokit OpenAPI package skew | No |
| 14 | Vercel AI SDK Azure URL | Partial (stale published SDK) |
| 15 | Hopx missing spec endpoints | Partial (stale published SDK) |
| 16 | APIContext spec vs HTTP | No as a class |

**Yes: 1. Partial: 3. No: 12.**

The one clean Yes is a generator that throws on every call. That is not "TypeScript and Python disagree on a field." It is "Python is dead." Our Widget demo is closer to incident 11/12 (typed client vs wire), and those two were **No** in the wild because they were streams or type-only.

---

## What this means

Real drift exists. Stripe, Directus, GitHub's Octokit pipeline, OpenAPI Generator users, and OpenAI's own Python types all show it in public.

Most of it is:

1. Spec missing live paths (Directus, APIContext).
2. One language or CLI published later (Stripe Go, Stripe CLI).
3. Generated code that does not compile or import (openapi-generator, Octokit types).
4. Types that are stricter or narrower than the wire (OpenAI `logprobs`, `ActionSearchSource`).

Lockstep's current harness is built for (a thin slice of) 4, and only for non-stream JSON, and only for TS vs Python clients **we generated**. It does not watch published packages, does not type-check, and does not discover undocumented HTTP.

Do not tell a buyer we would have caught Directus or stripe-go. We would not.
