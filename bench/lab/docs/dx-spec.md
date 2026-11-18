# DX specification

Written 2026-08-21 for Kit gate K1. This file is the rubric. It was written before any Lockstep generated output was scored.

The product sentence is generation plus proof, not generation alone. These rules say what a shipping developer surface does. K2 turns them into a score. K10's blind panel checks whether the rubric itself is honest.

## How to read a rule

Every rule has:

| Field | Meaning |
| --- | --- |
| id | Stable id. Surfaces: `TS`, `PY`, `CLI`, `MCP`, `DOC`, `PKG`. |
| statement | One sentence. What the surface does. |
| why | One sentence. What breaks if it does not. |
| exemplar | At least one real shipping SDK, CLI, MCP, or docs page. Package path or URL, plus what we saw. |
| kind | `standard`, `house`, or `opinion`. Defined below. |
| check | `auto:` an automated predicate, or `human:` the question a reviewer answers. |

Kinds:

- **standard.** At least two independent shipping products follow it, or it is a published platform rule (Node `exports`, PEP 561, Cobra, MCP spec, agents.md). This is the MD/ME floor.
- **house.** A Lockstep product claim. At least one real exemplar does something close. Scored on Lockstep kits. Reported on exemplars when the surface exists, but not used to fail an exemplar below 70.
- **opinion.** Seen in one vendor. Marked so we do not treat taste as a standard. Reported, not in the 70 floor.

A rule no shipping SDK follows is opinion, or it is not in this file.

## Applicability

Score a rule only when the surface exists in the directory under test.

- A TypeScript-only npm package is not failed for missing CLI, MCP, or Python.
- A generated Lockstep kit is expected to contain all six surfaces.
- `when applicable` means the OpenAPI/IR has that capability (list pages, `text/event-stream`, file bodies, refreshable tokens). Absence of the capability is not a fail.
- A migrate-only `package.json` bin is not a product CLI.
- TS-03 and TS-04 are N/A when the client has no retry implementation.
- DOC-07 is N/A when the page does not claim example output.

ME (K2) is the share of **applicable standard** rules the exemplar passes. If any of Stripe, Polar, Cloudflare, Square, or Adyen scores below 70 on that number, the rubric is wrong. Fix this file in the open and say why in `CAMPAIGN.md`.

MD uses the same code path as ME, plus applicable house rules on Lockstep output.

Do not add a rule after seeing Lockstep fail it. If a rule is wrong, say so, then change it.

## Coverage studied

SDK source was read from sandbox installs (`npm install --ignore-scripts` under `/tmp`, plus Python venvs). Docs and CLIs were read from official pages.

| Product | What we opened |
| --- | --- |
| Stripe | `stripe@22.5.0` (npm), `stripe==15.5.1` (PyPI), [error handling](https://docs.stripe.com/error-handling?lang=node), [CLI](https://docs.stripe.com/cli), [MCP](https://docs.stripe.com/mcp), [SDK versioning](https://docs.stripe.com/sdks/versioning) |
| Square | `square@45.1.0`, [Node patterns](https://developer.squareup.com/docs/sdks/nodejs/common-square-api-patterns), [v40 migration](https://developer.squareup.com/docs/sdks/nodejs/migration) |
| Adyen | `@adyen/api-library@32.0.0`, [idempotency](https://docs.adyen.com/development-resources/api-idempotency), [libraries](https://docs.adyen.com/development-resources/libraries) |
| Polar | `@polar-sh/sdk@0.49.0`, [TS SDK](https://polar.sh/docs/integrate/sdk/typescript), [Python SDK](https://polar.sh/docs/integrate/sdk/python), [MCP](https://polar.sh/docs/integrate/mcp) |
| Cloudflare | `cloudflare@7.1.0`, [Code Mode](https://blog.cloudflare.com/code-mode-mcp/), [Wrangler](https://developers.cloudflare.com/workers/wrangler/commands/general/) |
| Vercel | `@vercel/sdk@1.28.21`, [CLI deploy](https://vercel.com/docs/cli/deploy), [agent-friendly docs](https://vercel.com/academy/agent-friendly-apis/agent-friendly-docs) |
| OpenAI | `openai@7.5.0` (npm), `openai==2.48.0` (PyPI) |
| Anthropic | `@anthropic-ai/sdk@0.120.0`, `anthropic==0.125.0`, [errors](https://docs.anthropic.com/en/api/errors), [streaming](https://docs.anthropic.com/en/api/streaming), [code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp) |
| Plaid | `plaid@46.0.0`, [errors](https://plaid.com/docs/errors/), [hosts](https://plaid.com/docs/api/#api-host-and-environments) |
| Twilio | `twilio@6.1.0`, [CLI](https://twilio.com/docs/twilio-cli/quickstart) |
| Resend | `resend@6.21.0`, [Node](https://resend.com/docs/send-with-nodejs), [Python](https://resend.com/docs/send-with-python) |
| Clerk | `@clerk/backend@3.16.10`, [backend overview](https://clerk.com/docs/reference/backend/overview) |
| Linear | `@linear/sdk@90.0.0`, [MCP](https://linear.app/docs/mcp) |
| Shopify | `@shopify/admin-api-client@2.0.0`, `@shopify/shopify-api@14.0.0` |
| Metronome | docs + Stainless README pattern (typed errors, `maxRetries: 2`, item `for await`) |
| Autumn | `@useautumn/sdk` / `autumn-js` Speakeasy README (retries, standalone funcs; cursor lists, no iterator) |
| Also | [gh exit codes](https://cli.github.com/manual/gh_help_exit-codes), [Cobra](https://github.com/spf13/cobra), [agents.md](https://agents.md/), [Agent Skills](https://agentskills.io/specification), [Node package exports](https://nodejs.org/docs/latest/api/packages.html), [PEP 561](https://peps.python.org/pep-0561/) |

Published criticism that earned a rule a place: Stripe pins `Stripe-Version` to the SDK release ([versioning](https://docs.stripe.com/sdks/versioning)); Square's v40 rewrite named positional params as the old pain ([migration](https://developer.squareup.com/docs/sdks/nodejs/migration)); Adyen v28 moved required query params to the front ([release](https://github.com/Adyen/adyen-node-api-library/releases/tag/v28.0.0)); OpenAPI Generator pagination and discriminator bugs ([#5753](https://github.com/OpenAPITools/openapi-generator/issues/5753), [#23276](https://github.com/OpenAPITools/openapi-generator/issues/23276)); retry storms without jitter or `Retry-After` ([rack2cloud](https://www.rack2cloud.com/retry-storm-self-inflicted-ddos/), [openapi-generator#10384](https://github.com/OpenAPITools/openapi-generator/issues/10384)); Speakeasy vs Stainless "type faith" ([Speakeasy](https://speakeasy.com/blog/type-safe-vs-type-faith), [Stainless](https://www.stainless.com/docs/compare/speakeasy/)).

---

## TypeScript SDK

### TS-01 Typed errors carry status and request id

**Statement.** A failed HTTP call throws a typed error class with numeric status and a request-correlation id from the vendor header.
**Why.** Support and retries need the exact request, not a string dump.
**Exemplar.** Stripe `StripeError.statusCode` and `requestId`, logged in [error handling](https://docs.stripe.com/error-handling?lang=node). OpenAI `APIError.status` plus `requestID` from `x-request-id` (`openai/src/core/error.ts`). Adyen `HttpClientException.statusCode` and `apiError.requestId`.
**Kind.** standard
**Check.** auto: exported error class has status (or `statusCode`/`http_status`) and a request-id field (or documented alias). Fail if the only public field is `message`.

### TS-02 Error subclasses, not one blob

**Statement.** Callers can branch on named subclasses or a stable `type`/`code` for auth, rate limit, timeout, and invalid request.
**Why.** String matching on messages breaks when copy changes.
**Exemplar.** Stripe `StripeCardError`, `StripeRateLimitError`, `StripeAuthenticationError`, `StripeIdempotencyError` ([wiki](https://github.com/stripe/stripe-node/wiki/Error-Handling)). Cloudflare / OpenAI / Anthropic `APIError.generate` maps 401/404/429/5xx to named classes. Linear `RatelimitedLinearError`, `AuthenticationLinearError`.
**Kind.** standard
**Check.** auto: at least auth, rate-limit, and timeout-or-connection subclasses exist, or a documented stable `type`/`code` enum covers those cases.

### TS-03 Retries use jitter and honor Retry-After

**Statement.** When the client retries, delay uses jitter, and a `Retry-After` (or vendor equivalent) header caps or sets the sleep.
**Why.** Identical backoff without jitter is a retry storm. Ignoring `Retry-After` fights the server.
**Exemplar.** Square `requestWithRetries` reads `Retry-After` and `X-RateLimit-Reset`, `JITTER_FACTOR = 0.2` (`square/core/fetcher/requestWithRetries.js`); [error handling](https://developer.squareup.com/docs/build-basics/general-considerations/handling-errors). OpenAI / Anthropic `retryRequest` honors `retry-after-ms` then `retry-after` (cap 60s), then exponential backoff minus up to 25% jitter. Stripe `_getSleepTimeInMS` applies jitter; it does not read `Retry-After` (absent there). Criticism: [retry storms](https://www.rack2cloud.com/retry-storm-self-inflicted-ddos/), [openapi-generator#10384](https://github.com/OpenAPITools/openapi-generator/issues/10384).
**Kind.** standard
**Check.** auto: retry helper contains jitter and reads `Retry-After` or a documented vendor retry header. N/A if the client documents retries as absent (Adyen). Fail a kit that retries without both.

### TS-04 Retry policy is documented and overridable

**Statement.** Default max retries is written down. Callers can set it on the client and on one request.
**Why.** Hidden defaults are how storms start. Most users never configure retries.
**Exemplar.** Stripe `maxNetworkRetries` default 1, per-request override ([Passing Options](https://github.com/stripe/stripe-node/wiki/Passing-Options)). Square `maxRetries` default 2. Cloudflare / OpenAI / Metronome `maxRetries` default 2. Polar / Vercel `retryConfig` on client and call.
**Kind.** standard
**Check.** auto: client option and per-request option for max retries exist, or retries are documented as off with a way to turn them on (Twilio `autoRetry`, Shopify `retries`). N/A when the client has no retry implementation.

### TS-05 Idempotency keys on unsafe methods

**Statement.** POST, PUT, PATCH, and retryable DELETE accept an idempotency key. If the SDK retries an unsafe call, it attaches a key.
**Why.** A retried create must not double-charge.
**Exemplar.** Stripe auto-sets `Idempotency-Key` on v1 POST when retries are on, and on v2 POST/DELETE; user `idempotencyKey` in `RequestOptions`. Square body `idempotencyKey` required on mutating calls ([patterns](https://developer.squareup.com/docs/sdks/nodejs/common-square-api-patterns)). Adyen `IRequest.Options.idempotencyKey` -> `Idempotency-Key` ([docs](https://docs.adyen.com/development-resources/api-idempotency)). Resend `idempotencyKey` on send.
**Kind.** standard
**Check.** auto: unsafe generated methods accept an idempotency option; retry path sets a key when the caller did not. N/A if the spec has no unsafe methods.

### TS-06 Timeouts and cancellation

**Statement.** Every request has a timeout. Where the runtime is fetch, callers can pass `AbortSignal`.
**Why.** Hung sockets pin workers.
**Exemplar.** Stripe `timeout` default 80000 ms. Square `timeoutInSeconds` plus `abortSignal`, `SquareTimeoutError`. OpenAI / Anthropic `timeout` default 600000 and `signal?: AbortSignal`. Adyen `connectionTimeoutMillis` (abort signal absent).
**Kind.** standard
**Check.** auto: timeout option exists on client or request. auto: `AbortSignal` accepted if the HTTP stack is fetch. human: can the caller cancel an in-flight request?

### TS-07 Pagination is a language-native iterator

**Statement.** List methods are async-iterable over items. Page-at-a-time (`hasNextPage` / `getNextPage`) remains available. A bounded collect requires a limit.
**Why.** Manual cursor loops are where callers stop early or load the world. OpenAPI Generator has a history of broken page params ([#5753](https://github.com/OpenAPITools/openapi-generator/issues/5753)).
**Exemplar.** Stripe `ApiListPromise` is `AsyncIterableIterator` plus `autoPagingEach` / `autoPagingToArray({limit})`. Square `Page<T>` is `AsyncIterable`; `for await (const customer of customerPager)` ([patterns](https://developer.squareup.com/docs/sdks/nodejs/common-square-api-patterns)). Cloudflare / OpenAI / Anthropic / Metronome `PagePromise` yields items. Polar 0.49 yields pages, not items. Adyen: absent (manual cursor). Autumn: `next_cursor`, no iterator.
**Kind.** standard
**Check.** auto: list return type is `AsyncIterable` of the item type, or exposes `autoPaging*` / `paginate` (streaming) alongside `listAll` (collects every row into one array). Bounded `toArray` requires a limit. N/A if the spec has no list pages.

### TS-08 Auth is constructor or env, not a per-call string

**Statement.** The client reads a documented env var or constructor field and injects the scheme. Methods do not require a raw `Authorization` header.
**Why.** Keys passed into every call land in logs.
**Exemplar.** Stripe ctor `key`. Cloudflare `CLOUDFLARE_API_TOKEN`. Polar `POLAR_ACCESS_TOKEN`. OpenAI `OPENAI_API_KEY` as `Authorization: Bearer`. Anthropic `ANTHROPIC_API_KEY` as `X-Api-Key`. Twilio empty ctor reads `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN`. Adyen `Config.apiKey` or Basic username/password.
**Kind.** standard
**Check.** auto: client accepts token/apiKey; generated methods do not require raw Authorization. auto: documented env name is read when the ctor arg is omitted.

### TS-09 Multiple schemes and refresh, when the API has them

**Statement.** Each documented scheme is a named option, not one overloaded `token`. If the API issues refreshable tokens, the SDK exposes refresh.
**Why.** Clerk and Shopify callers mix session, machine, and OAuth. A single `token` field hides which scheme you sent.
**Exemplar.** Clerk `secretKey` vs `authenticateRequest({ acceptsToken })` for session, api_key, m2m, oauth. Linear `apiKey` vs `accessToken`. Twilio SID+token plus `ClientCredentialProviderBuilder`. Shopify OAuth `refreshToken` and static `adminApiAccessToken`. Adyen apiKey vs Basic. Stripe API keys do not refresh (N/A).
**Kind.** standard
**Check.** auto: each spec security scheme maps to a named client option. auto: refresh method exists when the spec has a refresh token flow. N/A if the spec has one static scheme.

### TS-10 Raw response access

**Statement.** The parsed body is default. Status, headers, and request id are available on success without a second HTTP client.
**Why.** Rate-limit headers and unknown fields live on the wire response.
**Exemplar.** Stripe `Response<T>.lastResponse.{headers,requestId,statusCode}`. Square `withRawResponse()`. OpenAI / Anthropic / Cloudflare `asResponse()` / `withResponse()`. Adyen success path: absent (headers kept on errors only).
**Kind.** standard
**Check.** auto: `lastResponse`, `withRawResponse`, `asResponse`, or `withResponse` exists on successful calls.

### TS-11 File upload is a typed uploadable

**Statement.** Upload methods accept `File`, `Blob`, stream, or a documented path wrapper, and set multipart (or the spec's documented encoding).
**Why.** JSON-only clients silently fail on files.
**Exemplar.** Stripe `Files.create` plus `FileData` / multipart processor. OpenAI / Anthropic `toFile` and `Uploadable`. Square `Uploadable` (`File` / `ReadStream` / `Blob`). Adyen LEM uses base64 `Attachment.content`, not multipart.
**Kind.** standard
**Check.** auto: upload operations accept stream/Blob/File or a documented upload type. N/A if the spec has no file bodies.

### TS-12 Streaming and binary download

**Statement.** `text/event-stream` operations return a typed event iterator and surface mid-stream errors. Binary downloads return a stream, not a fully buffered string.
**Why.** Stream errors after HTTP 200 are the hard case. PDFs blow memory if buffered.
**Exemplar.** OpenAI `Stream.fromSSEResponse` stops on `data: [DONE]`, throws `APIError` on a chunk `error`. Anthropic dispatches `event:` names, throws on `event: error` ([streaming](https://docs.anthropic.com/en/api/streaming)). Stripe `Quotes.pdf` uses `streaming: true` / `StripeStreamResponse`. Polar 0.49 / Vercel SDK / Cloudflare API client: first-class SSE absent (Cloudflare `Stream` is a product resource).
**Kind.** standard
**Check.** auto: operations with `text/event-stream` return an async iterator of events and throw on a mid-stream error event. auto: binary endpoints return a stream type. N/A if the spec has neither.

### TS-13 Semantic names, not path leftovers

**Statement.** Public methods read as `resource.verb` (`customers.list`, `emails.send`, `zones.create`). They do not leak `operationId` soup or leading `undefined` positionals.
**Why.** Square's v40 rewrite existed to kill `listCustomers(undefined, 10, undefined, "DESC")` ([migration](https://developer.squareup.com/docs/sdks/nodejs/migration)). Adyen v28 moved required query params to the front ([v28](https://github.com/Adyen/adyen-node-api-library/releases/tag/v28.0.0)). Vercel generated names like `replaceDomainsByDomainRecords` are the anti-pattern.
**Kind.** standard
**Check.** auto: no exported method matches `ByXByY` or `postV1`. auto: no required leading optional positional slots. human: does a stranger read the name as the domain verb?

### TS-14 Doc comments travel with the method

**Statement.** Every public method has a one-line summary. Params that can fail say why. Spec descriptions are not dropped.
**Why.** Hover text is the docs people actually read on a generated SDK.
**Exemplar.** Square `CustomersClient.list` `@param` + `@example`. Clerk `createUser` documents required Dashboard fields and rate limits. Twilio create options document E.164. Stripe field JSDoc on `StripeError` and `Files.create`.
**Kind.** standard
**Check.** auto: exported operations have JSDoc (or a matching `.d.ts` comment) with a summary. human: a param that the spec describes still has that sentence on the method.

### TS-15 Visible signatures, not operation-id passthrough

**Statement.** Public resource methods declare their own parameter list and return type. They do not type the method as `Parameters<Client["operationId"]>` or `ReturnType<Client["operationId"]>`.
**Why.** A signature that only names an internal operation id is not a signature callers can read or hover.
**Exemplar.** OpenAI `create(body: AdminAPIKeyCreateParams, options?: RequestOptions): APIPromise<...>`. Square `CustomersClient.create`. Stripe `customers.create` with named params, not a passthrough of the OpenAPI operation id.
**Kind.** standard
**Check.** auto: fail if a public method is typed as `Parameters<Client["..."]>` (or the same shape with another client class name).

### TS-16 Per-method examples

**Statement.** Public resource methods include a JSDoc `@example` that shows the call.
**Why.** Hover text without an example is how generated SDKs look unfinished. OpenAI and Square document the call next to the method.
**Exemplar.** OpenAI `@example` on `adminAPIKeys.create` / `retrieve`. Square `CustomersClient.list` `@example`.
**Kind.** house
**Check.** auto: the TypeScript surface contains `@example` on public methods.

### TS-17 Branchable error fields

**Statement.** Typed errors expose fields callers can branch on: a `code`, `type`, or `param`, plus the response `body`, `headers`, or `error` object.
**Why.** Status plus a message is not enough to handle auth, invalid request, and rate limit without string matching.
**Exemplar.** OpenAI `APIError` has `status`, `headers`, `error`, `code`, `param`, `type`, `requestID`. Stripe `StripeError` has `type`, `code`, `param`, `statusCode`. Anthropic typed errors keep response fields.
**Kind.** standard
**Check.** auto: exported error types declare `code`, `type`, or `param`, and also `body`, `headers`, or `error`.

### TS-18 Distinct error subclasses

**Statement.** Named error subclasses are not identical stubs. Each documents or carries a distinguishing field, or a mapper chooses the class from status.
**Why.** Four empty subclasses that only set `this.name` are recognizable as generated output and give callers nothing to branch on.
**Exemplar.** OpenAI `APIUserAbortError` / `APIConnectionTimeoutError` / `APIError.generate`. Stripe subclasses carry `type` / `code` / `param` beyond the name.
**Kind.** standard
**Check.** auto: N/A when fewer than two exported error subclasses exist. Fail when two or more subclasses are constructor-only `this.name` stubs.

---

## Python SDK

### PY-01 Errors print request id and status

**Statement.** The base API error exposes `request_id` and `http_status` / `status_code`. `__str__` includes the id.
**Why.** Logs become searchable without extra plumbing.
**Exemplar.** Stripe `StripeError.request_id` from `request-id`; `__str__` is `Request {id}: {msg}` (`stripe/_error.py`). OpenAI `APIStatusError.status_code` and `request_id` from `x-request-id`. Anthropic same from `request-id`.
**Kind.** standard
**Check.** auto: error type has `request_id` and status. auto: `str(err)` contains the id when present.

### PY-02 Sync and async are an explicit choice

**Statement.** The package documents whether it is sync, async, or both. If both, both clients share types and both execute against HTTP.
**Why.** A silent half-client is a type-only lie.
**Exemplar.** OpenAI `OpenAI` / `AsyncOpenAI`. Anthropic `Anthropic` / `AsyncAnthropic`. Polar preview `Polar` / `PolarAsync` ([docs](https://polar.sh/docs/integrate/sdk/python)). Stripe Python is sync (`requests`). Vercel official Python SDK: absent.
**Kind.** standard
**Check.** auto: README or module docstring states sync, async, or both. auto: if both classes exist, both have the same resource methods.

### PY-03 Pagination is an iterator

**Statement.** List helpers yield items via `paginate` (`auto_paging_iter`, async for) or return the full list via `list_all`.
**Why.** Same as TS-07. Callers should not write cursor loops.
**Exemplar.** Stripe `ListObject.auto_paging_iter()`. OpenAI / Anthropic async page iterators. Twilio `list` / `stream`. Polar preview documents paging on the versioned client.
**Kind.** standard
**Check.** auto: list helper is iterable over items. N/A if no list pages.

### PY-04 Retries match the TypeScript contract

**Statement.** Default retry count is documented. Jitter and `Retry-After` follow TS-03 and TS-04.
**Why.** Python that retries differently from TypeScript is a cross-language lie.
**Exemplar.** Stripe `max_network_retries` default 2. OpenAI / Anthropic `DEFAULT_MAX_RETRIES = 2`. Adyen Node has no retries; do not invent them for Adyen Python.
**Kind.** standard
**Check.** auto: same predicate as TS-03 and TS-04 on the Python client.

### PY-05 Stream helpers close the body

**Statement.** Streaming calls are context managers, or document an explicit `close`. Breaking iteration releases the connection.
**Why.** Leaked streams pin httpx connections. OpenAI's docstring requires the `with` form.
**Exemplar.** OpenAI `with client.chat.completions.stream(...) as stream`. Anthropic `MessageStream.__enter__` / `close`, `text_stream`, `get_final_message()`.
**Kind.** standard
**Check.** auto: stream helper implements context manager or `close`. N/A if no stream operations.

### PY-06 Python follows Python

**Statement.** Params are snake_case. Failures raise typed exceptions. The TS `{ data, error }` shape is not copied.
**Why.** Resend Node returns `{ data, error }` and says not to use try/catch. Resend Python raises `ResendError` subclasses and uses `reply_to` ([send-with-python](https://resend.com/docs/send-with-python)).
**Kind.** standard
**Check.** auto: public params are snake_case. auto: errors are exception classes, not a result tuple, unless the README says otherwise for that language.

### PY-07 Raw response accessor

**Statement.** Callers can keep the httpx/requests response next to the parsed body.
**Why.** Same as TS-10.
**Exemplar.** OpenAI / Anthropic `client.with_raw_response` and `with_streaming_response` (streaming variant does not eagerly read the body).
**Kind.** standard
**Check.** auto: `with_raw_response` or equivalent exists.

### PY-08 Auth from the environment

**Statement.** Constructor reads a documented env var when the key argument is omitted.
**Why.** Same as TS-08.
**Exemplar.** OpenAI `OPENAI_API_KEY`. Anthropic `ANTHROPIC_API_KEY`. Polar `POLAR_ACCESS_TOKEN`. Stripe `stripe.api_key` module default.
**Kind.** standard
**Check.** auto: documented env name is read when the key is omitted.

---

## CLI

### CLI-01 Published exit codes

**Statement.** Success is 0. Failure is non-zero. The table is documented. Cancellation and auth may use distinct codes.
**Why.** Scripts treat 0 as success.
**Exemplar.** Cobra: `Execute()` then `os.Exit(1)` on error. `gh` documents 0 / 1 / 2 canceled / 4 auth ([exit-codes](https://cli.github.com/manual/gh_help_exit-codes)). Stripe CLI `os.Exit(1)` on cobra error. Vercel deploy documents `code=$?`.
**Kind.** standard
**Check.** auto: a known-bad command exits non-zero. human: help or a `help exit-codes` page lists the table.

### CLI-02 JSON on stdout, diagnostics on stderr

**Statement.** `--format json` (or `--json`) writes only JSON to stdout. Spinners, version banners, and color stay off that stream.
**Why.** `jq` pipelines break on a prefix. Stripe had to move status off stdout ([stripe-cli#1421](https://github.com/stripe/stripe-cli/pull/1421)).
**Exemplar.** Stripe `--format JSON`, color disabled when stdout is not a TTY. Vercel standardized `--format=json` ([vercel#14609](https://github.com/vercel/vercel/pull/14609)). Wrangler `whoami --json`. `gh --json`.
**Kind.** standard
**Check.** auto: JSON mode piped to a parser succeeds with no non-JSON prefix.

### CLI-03 API errors exit non-zero

**Statement.** A 4xx/5xx from the API is a failed command, even when the error body is JSON.
**Why.** Stripe CLI issue: `stripe charges retrieve badid` printed error JSON and exited 0 ([#758](https://github.com/stripe/stripe-cli/issues/758)). That is the anti-pattern.
**Kind.** standard
**Check.** auto: a request that the API rejects exits non-zero. JSON mode still emits a parseable error object.

### CLI-04 Profiles, config path, and env override

**Statement.** Named profile or project, a config path flag, and an env token that wins in CI.
**Why.** Multi-account and agents cannot answer prompts.
**Exemplar.** Stripe `~/.config/stripe/config.toml`, `--project-name`, `--config`, `--api-key` / `STRIPE_API_KEY`. Wrangler `--profile`, `--env`, `--config`; `CLOUDFLARE_API_TOKEN` beats profiles. `gh`: `GH_CONFIG_DIR`, `GH_TOKEN`. Vercel `--token` / `VERCEL_TOKEN`, `--global-config`.
**Kind.** standard
**Check.** auto: token env is accepted. human: two profiles isolate credentials.

### CLI-05 Shell completion

**Statement.** `completion` (or equivalent) emits bash, zsh, fish, and PowerShell scripts. Completers write only completion lines to stdout.
**Why.** Discoverability. Stdout pollution poisons the completer.
**Exemplar.** Cobra generated completion. `stripe completion`. Wrangler `wrangler complete <SHELL>`.
**Kind.** standard
**Check.** auto: `completion bash` exits 0 and emits a script.

### CLI-06 Help reads like a product

**Statement.** Root `--help` names jobs a person can do, then flags. Resource help lists verbs. Invalid flags print one error line plus usage, not a stack.
**Why.** Help is the first product surface.
**Exemplar.** Stripe CLI opens with "build, test, and manage your Stripe integration"; `stripe customers --help` lists resource ops ([docs](https://docs.stripe.com/cli)). Cobra `Error:` plus usage. Twilio `twilio api core messages create`.
**Kind.** standard
**Check.** human: does root help name jobs, or dump every generated endpoint?

### CLI-07 Resource verb matches the SDK

**Statement.** `cli <resource> <verb>` uses the same words as `client.resource.verb`, in CLI casing: `client.orders.listItems` is `cli orders list-items`. No language escapes (`delete_` is `delete`).
**Why.** Humans and agents switch surfaces without a translation table.
**Exemplar.** Twilio CLI `twilio api core messages create` next to `client.messages.create`. Stripe CLI resource CRUD next to `stripe.customers`. Shopify CLI is an app scaffold, not an Admin API client (N/A for that pairing).
**Kind.** standard
**Check.** auto: every CLI resource/verb pair exists as an SDK method with the same two names.

### CLI-08 Deterministic machine output

**Statement.** JSON mode is stable key order for the documented fields. Streaming commands emit one JSON object per event (JSONL). Pretty banners are not mixed in.
**Why.** Agents and golden tests compare bytes, not vibes.
**Exemplar.** Stripe `listen` prints JSON objects to stdout. Anthropic docs: `ant messages create --stream --format jsonl`. Vercel non-interactive JSON contract: `status`, `reason`, `message`, `next[]` ([non-interactive-mode.md](https://github.com/vercel/vercel/blob/main/packages/cli/docs/non-interactive-mode.md)).
**Kind.** standard
**Check.** auto: two identical successful calls in JSON mode produce equal stdout. auto: a stream command yields parseable JSONL.

---

## MCP and agent surface

### MCP-01 Search plus execute, not one tool per endpoint

**Statement.** The always-loaded tool list is a handful of meta tools (search, execute, or search / details / read / write). It does not grow with operation count.
**Why.** Cloudflare measured one-tool-per-endpoint at about 1.17M tokens on 2500 endpoints, versus about 1000 tokens for `search` + `execute` ([Code Mode](https://blog.cloudflare.com/code-mode-mcp/)). Anthropic measured 150k down to about 2k with filesystem / search ([code execution](https://www.anthropic.com/engineering/code-execution-with-mcp)). Stripe MCP exposes `stripe_api_search`, `stripe_api_details`, `stripe_api_read`, `stripe_api_write` plus docs search, "without increasing the context window unnecessarily" ([docs](https://docs.stripe.com/mcp)).
**Kind.** standard
**Check.** auto: `tools/list` count is <= 15 and does not equal the OpenAPI operation count.

### MCP-02 Token budget is measured

**Statement.** Serialized `tools/list` plus skill frontmatter has a published token number. For a 2000-operation spec the always-loaded budget stays in the low thousands, not hundreds of thousands.
**Why.** A budget you cannot fail is not a budget. Cloudflare's claim is a fixed footprint as the API grows.
**Exemplar.** [Code Mode](https://blog.cloudflare.com/code-mode-mcp/) (~1000 tokens, fixed). Anthropic Tool Search: search tool plus a few loaded tools. Agent Skills: metadata always, body on activate ([spec](https://agentskills.io/specification)).
**Kind.** standard
**Check.** auto: token count of the `tools/list` array, not catalog fields. Fail if that array has more than 15 tools, or grows to the operation count on a spec larger than 15 operations.

### MCP-03 Catalog is real

**Statement.** Every catalog entry names an operation the SDK actually exports. Search does not invent paths.
**Why.** A hallucinated tool is worse than a missing one.
**Exemplar.** Cloudflare execute runs against the generated client, not against invented paths. Stripe `stripe_api_details` returns parameters for a real method.
**Kind.** standard
**Check.** auto: every catalog id maps to a generated SDK method. auto: search for a missing name returns empty, not a guess.

### MCP-04 Execute agrees with the SDK

**Statement.** The same operation through execute and through the SDK produces the same JSON (claim 3).
**Why.** Two answers for one call is the product failing.
**Exemplar.** Cloudflare Code Mode's execute path is "a type-aware SDK" in a V8 isolate ([Code Mode](https://blog.cloudflare.com/code-mode-mcp/)). No third-party MCP we read publishes a byte-compare suite. This is a Lockstep proof claim.
**Kind.** house
**Check.** auto: Harbor (and later real specs) run execute and SDK on the same scenario; JSON equal. A seeded catalog lie fails.

### MCP-05 Skills pack is SKILL.md

**Statement.** Agent extras ship as a skills directory with `SKILL.md` frontmatter (`name`, `description`) and optional `scripts/` / `references/`.
**Why.** Tool descriptions that embed the whole manual repeat MCP-01.
**Exemplar.** [agentskills.io](https://agentskills.io/specification). Anthropic ties saved execute functions to `SKILL.md` ([code execution](https://www.anthropic.com/engineering/code-execution-with-mcp)).
**Kind.** standard
**Check.** auto: each skill folder has `SKILL.md` with `name` and `description`.

### MCP-06 AGENTS.md at the kit root

**Statement.** The generated kit has `AGENTS.md` with build, test, and regenerate commands. README stays for humans.
**Why.** Agents look for this file. [agents.md](https://agents.md/) is the stewarded format (Agentic AI Foundation).
**Kind.** standard
**Check.** auto: `AGENTS.md` exists at the kit root and names at least one test or generate command.

### MCP-07 Debug and traces never print tokens

**Statement.** Default logs, MCP traces, and skill examples redact `Authorization` and named token env values.
**Why.** Polar 0.49 README says debug logging "will reveal secrets, like API tokens". That is the anti-pattern. Cloudflare debug redacts some auth headers. Plaid README: do not log the full axios error (`PLAID-SECRET` lives on `error.config.headers`).
**Kind.** standard
**Check.** auto: a fixture call with a token does not write that token to the log sink.

### MCP-08 Tool failures are tool results

**Statement.** A failed API call returns an MCP tool result with `isError: true`. Protocol errors stay for unknown tool and bad arguments.
**Why.** The model can recover from a tool error. A JSON-RPC failure ends the turn.
**Exemplar.** [MCP tools spec](https://modelcontextprotocol.io/specification/2024-11-05/server/tools).
**Kind.** standard
**Check.** auto: an API 4xx through execute is `isError: true`, not a transport crash.

---

## Docs

### DOC-01 Quickstart is install, auth, one call

**Statement.** The first page is under 15 lines: install, the real auth contract, construct, one domain call. An auth-free API says that it does not declare authentication instead of inventing an environment variable.
**Why.** Readers and agents copy the first block.
**Proxy.** The auto check stands in for teaching install and auth truth on the first page. It would look wrong if an auth-free API needed a fake token instruction to pass.
**Exemplar.** Resend [send-with-nodejs](https://resend.com/docs/send-with-nodejs). Polar [TS quickstart](https://polar.sh/docs/integrate/sdk/typescript). Twilio README "Test your installation". Vercel write-api-reference skill: show working code immediately.
**Kind.** standard
**Check.** human: is the first code block a complete request? auto: snippet names the install package and the env var.

### DOC-02 Example values look like real data

**Statement.** Examples use seed-shaped values, not `"string"` or `YOUR_VALUE_HERE`. Placeholders that must stay are double-clickable token names.
**Why.** Agents send the placeholder literally.
**Exemplar.** Vercel [agent-friendly docs](https://vercel.com/academy/agent-friendly-apis/agent-friendly-docs) and [writing-guidelines](https://github.com/vercel-labs/writing-guidelines).
**Kind.** standard
**Check.** auto: examples contain no `YOUR_VALUE_HERE` or JSON `"string"` sentinels in request bodies. Named placeholders such as `YOUR_API_KEY` stay allowed.

### DOC-03 Auth in examples is an env name

**Statement.** Docs show `process.env.STRIPE_API_KEY` / `POLAR_ACCESS_TOKEN`, not a live key. No `sk_live` in the corpus.
**Why.** Keys in docs get committed.
**Exemplar.** Polar quickstart `POLAR_ACCESS_TOKEN`. Stripe MCP: do not embed keys ([mcp](https://docs.stripe.com/mcp)). Stripe error-handling sample still uses a `YOUR_SECRET_KEY` placeholder (weaker). Plaid warns that axios errors contain `PLAID-SECRET`.
**Kind.** standard
**Check.** auto: no `sk_live` / long bearer in generated docs.

### DOC-04 Request ids are documented

**Statement.** Docs show how to print the request id on success and on error, and name the header.
**Why.** Support loops die without this.
**Exemplar.** Stripe [error handling](https://docs.stripe.com/error-handling?lang=node) prints `e.requestId`. Anthropic [errors](https://docs.anthropic.com/en/api/errors) "Request ID". OpenAI README "Request IDs" / `withResponse()`.
**Kind.** standard
**Check.** human: does the errors page show `.requestId` / `.request_id` and the header name?

### DOC-05 Docs match the install that exists

**Statement.** The documented package name, version tag, and constructor match what `npm install` / `pip install` of the documented tag actually exports.
**Why.** Polar docs advertise `@polar-sh/sdk@next` and `createPolar` from `@polar-sh/sdk/2026-04` while npm latest 0.49 is `new Polar()` (Speakeasy). Checkout pages still show the old constructor. That is a docs bug, not a user bug.
**Kind.** standard
**Check.** human: does the snippet install and construct against the published tag? auto: the first TypeScript snippet's `new ClassName` exists as a class or named export in the package. The first exported class in the file is not the oracle.

### DOC-06 Errors page with instanceof

**Statement.** A dedicated errors page shows catching the typed class, status, and request id.
**Why.** The first snippet people find is the one they ship.
**Exemplar.** Stripe [error handling](https://docs.stripe.com/error-handling?lang=node). Linear sdk-errors. Clerk backend overview. Twilio `RestException`.
**Kind.** standard
**Check.** human: does an errors page exist with an `instanceof` (or `except`) example?

### DOC-07 Documented output is a concrete value

**Statement.** An example that claims output shows the JSON (or a field list) the call produces. Machine consumers can compare it.
**Why.** "Returns the customer" is not an oracle.
**Exemplar.** Vercel agent-friendly docs: complete request and complete response. Stripe API reference shows response bodies. Speakeasy calls consumer tests "executable documentation" ([testing](https://speakeasy.com/api-design/testing)); that phrase is a vendor claim, not an industry standard. The nearest published "examples run" line is Vercel's component-docs rule ([docs.mdx](https://github.com/vercel/components.build/blob/main/skills/building-components/references/docs.mdx)).
**Kind.** standard
**Check.** auto: if the page claims example output (` ```json ` or an expected-output block), that block exists. N/A when the page does not claim output.

### DOC-08 Unrunnable examples are labeled and counted as page failures

**Statement.** Examples that cannot execute against the reference server say so in the page. They are not silently skipped. A broken example fails the docs suite (claim 4).
**Why.** Silent skips make green docs that lie.
**Exemplar.** No Stripe / Polar / Vercel standard is titled "every example runs." Closest: Vercel component-docs "runnable and tested"; Stripe Workbench Run. This rule is a Lockstep proof claim.
**Kind.** house
**Check.** auto: unlabeled examples compile, run against the reference server, and match the documented output. auto: a seeded broken example fails the suite. auto: labeled-unrunnable examples are counted on the page. auto: Go or stream examples must contain `unrunnable`; a runnable TypeScript fence without a following JSON block fails.

---

## Packaging

### PKG-01 Public entry is `exports`

**Statement.** `package.json` has an `exports` map. Unlisted deep imports fail.
**Why.** `dist/internal` is not a supported API.
**Exemplar.** Node [packages](https://nodejs.org/docs/latest/api/packages.html). Square, Polar, Cloudflare, OpenAI, Clerk, Linear ship `exports`. Adyen 32 uses `main` only (`lib/src/index.js`).
**Kind.** standard
**Check.** auto: `exports` exists. auto (kit): `.` `types` and `default` are `./sdk.ts`, and `sdk.ts` has no parameter properties. auto: an unlisted path does not resolve.

### PKG-02 Types on every export leaf

**Statement.** Each `exports` leaf has `types` (or `types`/`default` conditions). Top-level `types` remains for old resolvers.
**Why.** `node16` / `bundler` resolve nested `types`, not only the root field.
**Exemplar.** TypeScript [modules reference](https://www.typescriptlang.org/docs/handbook/modules/reference.html). OpenAI / Anthropic / Polar / Square attach `types` on export entries.
**Kind.** standard
**Check.** auto: every export leaf names a shipped `.d.ts`.

### PKG-03 Tree-shakeable surface

**Statement.** `sideEffects` is `false` or an explicit list, and/or a documented subpath or tree-shake entry exists so one resource can be imported without evaluating the world.
**Why.** A fat barrel is a product decision. Cloudflare ships `./tree-shakable`. Polar and Square set `sideEffects: false`. Stripe has conditional `exports` but no `sideEffects`. Adyen: absent.
**Kind.** standard
**Check.** auto: `sideEffects` is set or a documented tree-shake / funcs / resource subpath is in `exports`.

### PKG-04 Engines and runtime floor

**Statement.** `engines.node` states the supported Node range.
**Why.** Consumers hit silent runtime breaks. Stripe also publishes a language-support table that ages on a second clock ([SDK versioning](https://docs.stripe.com/sdks/versioning)).
**Exemplar.** Twilio / Resend / Clerk `>=20`. Linear `>=18`. Shopify API `>=22`. OpenAI `>=22`.
**Kind.** standard
**Check.** auto: `engines.node` present.

### PKG-05 `py.typed` in the wheel

**Statement.** The Python package ships `py.typed` inside the import package.
**Why.** Without the marker, mypy treats the install as untyped ([PEP 561](https://peps.python.org/pep-0561/)).
**Exemplar.** OpenAI and Anthropic wheels include `py.typed`. Polar preview documents typed clients.
**Kind.** standard
**Check.** auto: `py.typed` exists inside the import package. N/A if Python is not shipped.

### PKG-06 Construct in one import

**Statement.** `import { Client } from 'pkg'; new Client(opts)` works with no required adapter side-effect import.
**Why.** `@shopify/shopify-api` requires `@shopify/shopify-api/adapters/node` first or you get "Missing adapter implementation." Resend, Twilio, Linear, Clerk, Stripe, Square construct in one import. Shopify's thin `@shopify/admin-api-client` is the better split.
**Kind.** standard
**Check.** auto: constructing the documented client needs one import.

### PKG-07 User-Agent and pinned API version

**Statement.** Requests send a User-Agent that includes the package version. If the API is versioned, the client pins the version (header or import path), and does not silently follow an account default.
**Why.** Stripe SDKs pin `Stripe-Version` to the release-time API ([versioning](https://docs.stripe.com/sdks/versioning)). Anthropic sends `anthropic-version: 2023-06-01`. Plaid sends `Plaid-Version: 2020-09-14`. Polar docs pin `@polar-sh/sdk/2026-04`. Account-default drift is how "it just worked" until a field vanished.
**Kind.** standard
**Check.** auto: User-Agent contains the package name and version. auto: version header or versioned import exists when the spec declares a version.

### PKG-08 Install friction is honest

**Statement.** README install command matches the published name. Optional peers are marked `peerDependenciesMeta.optional`. Node `type` is set (`module` or `commonjs`).
**Why.** Wrong package name and surprise peer warnings are the first five minutes. Clerk tells you not to double-install `@clerk/backend` when the framework SDK already includes it. Resend tells agents the package is `resend`, not `@resend/node`.
**Kind.** standard
**Check.** auto: README install line equals `name` in `package.json`. auto: `"type"` is set. auto: every optional peer is marked optional.

---

## House claims that are not extra surfaces

These restated the four executable claims so K2 can attach them to a surface without inventing new ones.

| Claim | Rule |
| --- | --- |
| SDK equals HTTP | Existing harness, not a DX taste rule |
| CLI equals SDK, JSON byte for byte | CLI-07 + CLI-08, proven in K6 |
| MCP catalog real, execute agrees | MCP-03 + MCP-04 |
| Documented examples run | DOC-07 + DOC-08 |

## Opinion (not in the 70 floor)

Seen in one vendor. Keep them visible so we do not "discover" them later as standards.

| Id | Statement | Who | Check |
| --- | --- | --- | --- |
| OP-01 | `--json` requires an explicit field list | `gh --json` | human: do we want this? default no |
| OP-02 | Exit 4 means auth required | `gh` | Cobra default is 1 for all errors |
| OP-03 | Import-path API version (`@polar-sh/sdk/2026-04`) | Polar | Stripe pins via package version + header |
| OP-04 | Runtime Zod on every response | Speakeasy (Vercel, Polar 0.49) | Stainless / Cloudflare refuse it for bundle and forward-compat |
| OP-05 | `{ data, error }` instead of throw, in TypeScript | Resend Node | Resend Python throws; other TS SDKs throw |
| OP-06 | Workbench-in-dashboard as the executable-example host | Stripe | Polar / Vercel use markdown + repos |
| OP-07 | `--format=json` deprecating `--json` | Vercel | Stripe and `gh` still use `--json` |

OP-04 is the important one: requiring runtime response validation would fail Cloudflare and OpenAI and would be a rubric written to punish Stainless. We do not require it.

## What we did not turn into rules

- Cloning a customer's class names or file layout. One house style. Square `SquareClient` vs Stripe `Stripe` is branding, not DX.
- Hosted MCP OAuth as a requirement. Stripe, Linear, and Cloudflare offer it. Lockstep kits are owned code; tokens stay in the environment.
- One-tool-per-resource community Polar MCP. Not official.
- Adyen client retries. Absent; N/A on TS-03 for that package, required on a Lockstep kit.
- "Every example runs" as a named industry standard. Not found. DOC-08 is house.
- Webhooks as an SDK surface. Out of scope this phase (`DECISIONS.md`).
- Go execution. Generated only, outside the conformance guarantee.

## Automatable versus human

Counted from the `Check` lines on TS/PY/CLI/MCP/DOC/PKG (58 rules). A rule with both auto and human counts as auto if the auto predicate can fail the score; the human line is extra review.

| Surface | Rules | Auto | Human-only |
| --- | ---: | ---: | ---: |
| TS SDK | 18 | 18 | 0 |
| Python SDK | 8 | 8 | 0 |
| CLI | 8 | 7 | 1 (CLI-06 help voice) |
| MCP and agent | 8 | 8 | 0 |
| Docs | 8 | 6 | 2 (DOC-04 request-id page, DOC-06 errors page) |
| Packaging | 8 | 8 | 0 |
| **Total** | **58** | **55** | **3** |

Plus 7 opinion rows, all human, not in MD/ME.

TS-06, TS-13, TS-14, CLI-01, CLI-04, DOC-01, and DOC-05 have a human clause next to auto. They still score on the auto half.

K2 must use this file as the only rule list. Same code path for Lockstep output and the five exemplars. No special cases. No partial credit the exemplars do not get.
