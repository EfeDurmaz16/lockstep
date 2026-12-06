# The generated TypeScript SDK

This page describes what `lockstep generate` writes for TypeScript, and why it is shaped that way.

## Layout

```text
sdk/
  index.ts            every public name, re-exported
  client.ts           the client class: one lazy accessor per resource, root operations
  models/<group>.ts   schemas and request types, one module per group
  resources/<path>.ts one class per resource; each method is one runtime call
  errors.ts           per-code error classes, only when the API declares error codes
  lib/hooks.ts        your hooks; written once, never overwritten
  core/               the runtime, vendored byte for byte from Lockstep's runtime/ts/src
    constants.ts      the kit's own values: product, env names, auth schemes, user agent
sdk.ts                re-exports sdk/index.ts
tests/ts/**           per-method tests and mechanics tests on a loopback server
```

The runtime does the work: auth, retries, timeouts, redirects, decode, pagination, streams, uploads, errors, logging, hooks and the tracer bridge. Every kit vendors the same tree unchanged; only `core/constants.ts` differs per kit. `.lockstep/runtime.json` records the runtime version and the sha256 of every vendored file.

Each method in `resources/` holds one operation descriptor (`const _OP_<NAME> = {...} as const satisfies OperationDescriptor`) and one call to the runtime (`call`, `list`, `stream` or `callOrStream`). No method carries transport logic of its own.

`sdk.ts` re-exports the module tree, so older imports keep working. It goes in a later release. The kit's CLI and MCP server (`agent/cli.ts`, `agent/mcp-server.ts`) import `sdk/index.ts` and the package name, not `sdk.ts`.

The npm package ships the compiled tree:

| Import | Resolves to |
| --- | --- |
| `<pkg>` from ESM | `dist/sdk.mjs`, which re-exports `dist/sdk/index.mjs` |
| `<pkg>` from CJS | `dist/sdk.cjs` |
| `<pkg>/webhooks` | the webhook verifier, when the spec declares webhooks |

## Branding

The SDK carries the API owner's name. The env prefix comes from the API title (`Acme Billing API` gives `ACME_BILLING`) and can be set in `lockstep.yaml` under `publish.envPrefix`.

| Thing | Value |
| --- | --- |
| Credential env var | `<PREFIX>_API_KEY`, read when `apiKey` is not passed |
| Base URL env var | `<PREFIX>_BASE_URL` |
| Log level env var | `<PREFIX>_LOG` (`off`, `error`, `warn`, `info`, `debug`) |
| User agent | `<slug>-ts/<version>` |

## Client and request options

`ClientOptions`: `apiKey`, `baseUrl`, `username` and `password` (basic auth), `clientId` and `clientSecret` (OAuth client credentials), `credentials` (one value per scheme id), `defaultHeaders`, `defaultQuery`, `maxRetries`, `timeout`, `apiVersion`, `logLevel`, `logger`, `hooks`, `tracer`, `fetch`.

`RequestOptions`, the last argument of every method: `headers` (a value of `null` deletes a default header), `query`, `timeout`, `signal`, `maxRetries`, `idempotencyKey`, `pageToken`.

`client.withOptions({ ... })` returns a copy with some options replaced; the original is unchanged. `client.request(...)` reaches a path the spec does not declare, with the same auth, retries and errors.

A method takes its path values first, then one params object that holds the query, header, cookie and body fields, then `RequestOptions`.

## Responses

| The spec says | The method returns |
| --- | --- |
| JSON with a schema | `APIPromise<Model>` |
| a paginated list | `PagePromise`: await it for the first page, `for await` it for every item, `.iterPages()` for one page at a time, `.toArray({ limit })` with the limit required |
| an empty success | `APIPromise<void>` |
| `text/*` | `APIPromise<string>` |
| binary media | `APIPromise<Response>`, bytes untouched |
| `text/event-stream` | `APIPromise<Stream<Event>>` |
| JSON or a stream, by a `stream` flag | overloads on the flag: `stream: true` returns a stream, otherwise the JSON body |

Every `APIPromise` has `withResponse()` (data, raw `Response`, request id) and `asResponse()`. A list sends nothing until it is awaited or iterated. A page has `items`, `body`, `requestId`, `hasNextPage()`, `getNextPage()` and `nextPageToken`; pass the token back as `RequestOptions.pageToken` to resume.

The six page kinds are cursor, after-id, page number, offset, Link header and next URL. A Link header on another origin ends the list; a next URL on another origin raises `RedirectRefusedError`. A page that repeats the previous one stops the walk with an error.

Integers above 2^53 come back as decimal strings, so an int64 output field is typed `number | string`.

## Errors

One class per error kind, named in `runtime/contract.json`: `ApiError` is the base, then `BadRequestError`, `AuthenticationError`, `ForbiddenError`, `NotFoundError`, `ConflictError`, `UnprocessableEntityError`, `RateLimitError`, `InternalServerError`, `ApiConnectionError`, `TimeoutError`, `RequestAbortedError`, `RedirectRefusedError`, `MissingCredentialError`, `ResponseDecodeError`, `ValidationError`, `StreamError`. Each has `kind`, `status`, `code`, `requestId`, `retryable`, `body`, `headers` and `docUrl`. The message reads `<status> <code>: <message> (request id <id>)`, and every credential the request carried is removed from it. `ApiError.isInstance(value)` also matches an error thrown by another copy of the package.

`naming.errors` in `lockstep.yaml` renames an error class at the package root (`NotFoundError as MissingError`).

## Retries and idempotency

Two retries by default for connection failures, timeouts, 408, 409, 429 and 5xx. Backoff starts at 500 ms and doubles to 8 s with up to 25 percent jitter, at most 120 s of waiting per call, and the client allows 20 retries per 10 s in all. `Retry-After` (seconds or a date) and `retry-after-ms` are obeyed up to 60 s. `x-should-retry` from the server overrides the status table. A retry carries `x-retry-count`. Each attempt times out after 60 s.

An unsafe call is retried only with an idempotency key. The SDK sends the caller's key (`RequestOptions.idempotencyKey`) and reuses it on every attempt. It makes a key itself only when `idempotency.mint: when-declared` is set and the operation declares the header; the key is `<slug>-retry-<uuid>`. The default is `never`.

## Credentials

The credential is client configuration, never an argument of a call. When the API requires auth and no credential resolves at all, the constructor throws `MissingCredentialError` naming the option and the env variable. When the spec declares no security scheme, the SDK sends `<PREFIX>_API_KEY` as a bearer token when it is set; `auth.fallback: none` turns that off.

OAuth client credentials: the token is fetched from the spec's token URL, cached until 30 s before it expires, fetched once for concurrent calls, and dropped and fetched again after a 401.

## Safety

A path value of `''`, `.`, `..` or their percent-encoded forms is refused before anything is sent. A redirect to the same origin is followed up to five hops. A redirect to another origin is followed only for a GET or HEAD download, with the credentials, cookies and API version header dropped; anything else raises `RedirectRefusedError` and is not retried.

## Platform headers

Each request carries `x-<slug>-client-lang`, `-package-version`, `-os`, `-arch`, `-runtime` and `-runtime-version`. `sdk.platformHeaders: false` turns them off.

## Limits

- A GraphQL kit does not work on the native SDK yet: a call sends only the variables, not the document.
- Opt-in response validation (`validate: true`) and the `ok: false` LogicalError envelope of the old SDK are gone.
- A credential that already carries a scheme (`Basic xyz`) gets `Bearer ` in front of it.
- Method docs are one line, the summary and the route, with no `@example`, `@returns` or `@throws`.
