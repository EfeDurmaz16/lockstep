# The generated TypeScript SDK

This page describes what `lockstep generate` writes for TypeScript, and why it is shaped that way.

## Layout

```text
sdk/
  index.ts            every public name, re-exported
  client.ts           the full client: one field per resource
  types.ts            schemas and request types
  core/
    client.ts         the transport: auth, retries, timeouts, errors. Knows no operation.
    options.ts        ClientOptions, RequestOptions, auth types
    api-promise.ts    APIPromise and PagePromise
    errors.ts         the error hierarchy
    pagination.ts     cursor and link helpers
    validation.ts     response schemas, loaded by the full client only
    form.ts, sse.ts, graphql.ts   present when the API needs them
  resources/
    <resource>.ts     one class per resource, with its operations and pagers
sdk.ts                the same modules joined into one file
```

One emitter writes the SDK once. `sdk/` is that text split at module boundaries, and `sdk.ts` is the same text with the boundaries removed. They cannot drift, because neither is written by hand or by a second emitter. `sdk.ts` stays because `cli.ts`, `mcp.ts` and `lockstep check` load a single file.

The npm package compiles `sdk/` one output file per module, so a bundler drops every resource the application does not import:

| Import | Resolves to |
| --- | --- |
| `<pkg>` from ESM | `dist/sdk/index.mjs`, the module tree's index: every public name |
| `<pkg>` from CJS | `dist/sdk.cjs`, the whole client in one file |
| `<pkg>/modules` | `dist/sdk/index.mjs`, the same index |
| `<pkg>/core` | `dist/sdk/core/index.mjs`: the transport class, the error classes and the option types, no resource |
| `<pkg>/resources/<name>` | `dist/sdk/resources/<name>.mjs`, one resource |

```ts
import { AcmeCore, NotFoundError, type RequestOptions } from "acme/core";
import { OrdersResource } from "acme/resources/orders";

const orders = new OrdersResource(new AcmeCore());
try {
  for await (const order of orders.list({ status: "paid" })) console.log(order.id);
} catch (error) {
  if (error instanceof NotFoundError) console.log("no such orders");
}
```

From ESM, the root and every subpath load one copy of each class, so an error thrown through `acme/resources/orders` is `instanceof` the `NotFoundError` imported from `acme`, and a root `AcmeClient` can be handed to a subpath resource. The CJS build is a second copy: across it, use `ApiError.isInstance(value)` (and the same static on every subclass) instead of `instanceof`.

The subpaths are ESM only. A CJS caller loads them with `require()`, which needs Node 22.12 or later (the package's `engines` floor). Their types are `.d.mts`, so a CJS TypeScript caller needs `module: nodenext` to type them.

## Branding

The SDK carries the API owner's name. The env prefix comes from the API title (`Acme Billing API` gives `ACME_BILLING`) and can be set in `lockstep.yaml`:

```yaml
publish:
  envPrefix: ACME
```

| Thing | Value |
| --- | --- |
| Credential env var | `<PREFIX>_API_KEY`, read when neither `apiKey`, `token` nor `auth` is passed |
| Base URL env var | `<PREFIX>_BASE_URL` |
| User agent | `<npm name>/<version>` |
| `VERSION` export | the package version |

## Client and request options

`ClientOptions`: `apiKey`, `baseUrl`, `auth`, `headers`, `defaultQuery`, `maxRetries`, `timeout`, `validate`, `fetch`, `transport`, `retryPolicy`.

`RequestOptions`, the last argument of every method: `headers`, `query`, `timeout`, `signal`, `maxRetries`, `idempotencyKey`, `maxElapsedTime`, `lastEventId`.

`client.withOptions({ ... })` returns a copy with some options replaced. Its `headers` add to the client's own, and `fetch` or `transport` replaces the other. A per-request header set to `undefined` is removed from that request, including the credential header auth would add. `client.call(method, path, { body, query, headers })` reaches a path the spec does not declare yet, with the same auth, retries and errors.

## Responses

| The spec says | The method returns |
| --- | --- |
| JSON with a schema | `APIPromise<Model>` |
| a paginated list | `PagePromise<Page, Item>`: await it for the first page, `for await` it for every row, or `.pages()` for one page at a time |
| a 204 or 205, or a write (POST, PUT, PATCH, DELETE) whose success has no `content` | `APIPromise<void>`. Resolves to `undefined` |
| a GET whose success has no `content` | `APIPromise<unknown>`. The spec did not describe the body, so the caller can still read it |
| `application/json` with an empty schema | `APIPromise<unknown>`. The spec promises JSON and says nothing about its shape |
| `audio/*`, `image/*`, `application/octet-stream` and other non-text media | `APIPromise<Response>`, bytes untouched |
| `text/*` | `APIPromise<string>` |
| `text/event-stream` | `APIPromise<Array<Event>>`, plus `stream()` returning `SSEStream<Event>` and `iterate()`. `Event` is the `text/event-stream` schema, never the JSON body's schema when the same response declares both. With no event schema it is `unknown` |

An empty body on any 2xx resolves to `undefined`, never to a decode error after the server has done the work. A body that claims JSON and does not parse is still a `ResponseDecodeError`. The generated CLI prints nothing for such a call, and the MCP server answers `null`.

Every `APIPromise` has `withResponse()` (data, raw `Response`, request id) and `asResponse()`.

A list call sends nothing until it is awaited or iterated, and iterating never fetches a page twice.

```ts
for await (const page of client.orders.list({ status: "paid" }).pages()) {
  console.log(page.items.length, page.data.next_cursor); // rows of this page, and the body as sent
  if (enough) break;                                     // the next page is never requested
}
```

A page that says `has_more: true` and carries no cursor field (Resend, Stripe, OpenAI lists) is continued from the last row's id, sent in the list's after-style parameter (`after`, `starting_after`). When nothing on such a page can continue the walk, iteration throws instead of ending early, because ending would drop the rows the server said were left.

Each page is a `ListPage<Page, Item>`: `data` is the response body and `items` are its rows. The resource also carries the walker as a method (`client.orders.pages()`), next to `paginate()` and `listAll()`. To resume later, keep the cursor from `page.data` and pass it back as the list's cursor parameter.

## Credentials

The credential is client configuration, never an argument of a call. When a spec declares its API key as a header parameter on every operation (ElevenLabs writes `xi-api-key` 374 times and declares no security scheme), the parser reads that as the API's auth scheme and takes the header out of the operation's inputs. Every surface then sends the key from its config. A header parameter that is not the operation's credential stays a typed argument.

## Errors

`ApiError` is the base. Subclasses: `BadRequestError` (400), `AuthenticationError` (401), `ForbiddenError` (403), `NotFoundError` (404), `ConflictError` (409), `UnprocessableEntityError` (422), `RateLimitError` (429), `InternalServerError` (5xx), `TimeoutError`, `RequestAbortedError`, `ApiConnectionError`, `ResponseDecodeError`.

Each error has `status`, `headers`, `body`, `code`, `requestId` and `retryable`. The request id is read from `x-request-id`, `request-id`, `x-amzn-requestid`, `x-amz-request-id`, `x-correlation-id` or `cf-ray`. `JSON.stringify(error)` gives the useful fields.

`ApiError.isInstance(value)` works like `instanceof` and is also true for an error thrown by another copy of the package, such as the CJS build next to the ESM build. It works on every subclass.

## Retries

Two retries by default for connection failures, timeouts, 408, 409, 429 and 5xx, with backoff from 1 second doubling to 8 seconds and up to 20 percent jitter. `Retry-After` and `retry-after-ms` are obeyed. `x-should-retry: true` or `false` from the server overrides the status table, and the error's `retryable` says the same. A retry carries `x-retry-count`.

An unsafe call (POST, PATCH) is retried only when the caller supplied an idempotency key, through `opts.idempotencyKey` or the operation's `Idempotency-Key` header. The SDK reuses that key on every attempt and never invents one. See `DECISIONS.md`, "An idempotency key is the caller's, never the client's".

## Safety

A path parameter equal to `.` or `..`, or one that is empty, `null` or `undefined`, is refused before anything is sent, so an id from user input cannot change the route (`delete_("")` would otherwise address the collection). The empty case throws a `TypeError` from the call itself, the way Stainless's `path` helper does. Credentials are redacted in errors and in `lastRequest`. A cross-origin redirect is refused for an authenticated call.

## Limits

- A page object has `data` and `items`. It has no `hasNextPage()` or `getNextPage()`: the walker decides whether another page exists only after the loop asks for it.
- An operation that answers either JSON or an event stream depending on a `stream` flag is still emitted as a stream operation only.
- Logging, lifecycle hooks and OpenTelemetry are not emitted.
- Response enums are closed unions.
