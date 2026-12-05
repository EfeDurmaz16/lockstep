# The generated Python SDK

This page describes what `lockstep generate` writes for Python, and why it is shaped that way.

## Layout

```text
pyproject.toml
src/<pkg>/
  __init__.py         the clients, the error classes and the runtime names
  _client.py          <Name>Client and Async<Name>Client: one lazy property per resource
  _resource.py        SyncAPIResource and AsyncAPIResource bases
  _types.py           RequestOptionsArgs, the per-call keywords
  resources/**        one module per resource; each method is one runtime call
  types/**            pydantic models and TypedDicts, loaded on first use
  lib/hooks.py        your hooks; written once, never overwritten
  _runtime/           the runtime, vendored byte for byte from Lockstep's runtime/python/lockstep_runtime
    _constants.py     the kit's own values: product, env names, auth schemes, user agent
  py.typed
sdk.py                adds src to the path and re-exports the package
tests/python/**       per-method tests and mechanics tests on a loopback server
```

The runtime does the work: auth, retries, timeouts, redirects, decode, pagination, streams, uploads, errors, logging, hooks and the tracer bridge. Its sync client is generated from the async one (`runtime/python/scripts/unasync.py`), so the two behave the same. Every kit vendors the same tree; only `_runtime/_constants.py` differs per kit. `.lockstep/runtime.json` records the runtime version and the sha256 of every vendored file.

Each method holds one operation descriptor (`_OP_<NAME>: OperationDescriptor = {...}`) and one call to the runtime. Sync and async methods are rendered from one tree.

The package supports Python 3.9 and later and depends on `httpx`, `pydantic` 2 and `typing-extensions`. Importing it starts no thread and imports no OpenTelemetry package; `resources` and `types` modules load when first used.

## Results are models

A JSON response is a pydantic model on the runtime's lenient `BaseModel`: unknown fields and unknown enum values are kept, and a field that does not fit its type keeps the value as sent. `model.to_dict()` and `model.to_json()` give plain data. `strict_responses=True` on the client (or `sdk.strictResponses: true` in `lockstep.yaml`) raises `ValidationError` instead.

This is a breaking change from the older SDK, which returned dicts. Code that indexed a result as a dict uses attributes or `to_dict()` now. There is no dict mode.

Input objects are TypedDicts. Output enums are open (`Union[Literal[...], str]`); input enums are closed. One typing style is used on every floor: `Optional[...]`, `Union[...]` and builtin generics.

## Client and request options

```python
from harbor import HarborClient

client = HarborClient(api_key="...", base_url="https://api.example.com")
customer = client.customers.get("cus_123")
```

Constructor keywords: `api_key`, `base_url`, one keyword per other credential (a scheme not on the main variable, `username` and `password` for basic auth, `client_id` and `client_secret` for OAuth), `timeout` (seconds), `max_retries`, `default_headers`, `default_query`, `http_client`, `api_version`, `hooks`, `tracer`, `log_level`, `strict_responses`. A misspelled keyword raises `TypeError`.

Path values are positional; every other field is keyword-only. Per-call keywords: `extra_headers` (a value of `None` deletes a default header), `extra_query`, `extra_body`, `timeout`, `max_retries`, `idempotency_key`.

`client.with_options(...)` returns a copy; the original is unchanged. Every resource has `with_raw_response` and `with_streaming_response`.

## Lists and streams

A list method returns a paginator that sends nothing until it is used. Iterate it for every item, call `first_page()` (sync) or await it (async) for one page, `iter_pages()` for a page at a time, or `to_list(limit=...)` with the limit required. A page has `items`, `body`, `request_id` and `next_page_token`. The six page kinds, the other-origin rules and the repeat guard are the same as in TypeScript ([typescript-sdk.md](typescript-sdk.md)).

An event stream is a `Stream` or `AsyncStream` used inside a `with` block. A JSON-or-stream operation has overloads on the `stream` flag.

## Errors

Error classes, named in `runtime/contract.json`: `ApiError`, `BadRequestError`, `AuthenticationError`, `ForbiddenError`, `NotFoundError`, `ConflictError`, `UnprocessableEntityError`, `RateLimitError`, `InternalServerError`, `ApiConnectionError`, `ApiTimeoutError`, `RequestAbortedError`, `RedirectRefusedError`, `MissingCredentialError`, `ResponseDecodeError`, `ValidationError`, `StreamError`. Each has `status`, `code`, `request_id`, `retryable`, `body` and `headers`. `str(error)` reads `<status> <code>: <message> (request id <id>)`, with every sent credential removed.

## Retries, idempotency, credentials, safety

The same contract as TypeScript: the retry table and backoff, the 60 s attempt timeout, no idempotency key made by default (`idempotency.mint: when-declared` turns minting on for operations that declare the header), `MissingCredentialError` at construction when nothing resolves, the bearer fallback for specs with no scheme, OAuth client credentials with a cached token, path refusal, and the redirect rule. See [typescript-sdk.md](typescript-sdk.md).

## Limits

- `naming.errors` renames in `lockstep.yaml` and per-code error subclasses are not applied to Python yet.
- Method docstrings are one line, the summary and the route, with no Args or Raises section.
- File inputs are read into memory before they are sent.
- Hooks are plain callables in the async client too.
