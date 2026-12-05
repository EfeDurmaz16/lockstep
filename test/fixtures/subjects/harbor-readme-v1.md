# Harbor

<!-- verbatim:start -->
Lockstep reference environment. Not a customer. A shop API with auth, pagination, nested resources, and known published-client bugs.
<!-- verbatim:end -->

Typed TypeScript and Python clients for the Harbor API, with a `harbor` command line and MCP tools for agents. 12 operations across 4 resources. A Go module is generated beside them in `go/`; its quickstart is `go/README.md`.

## Installation

This package is not published to npm or PyPI yet. Install it from this folder; `/path/to/harbor-kit` below is where the folder sits on your machine.

TypeScript or JavaScript:

```bash
npm install /path/to/harbor-kit
```

Python:

```bash
pip install /path/to/harbor-kit
```

### Requirements

Node.js 22 or later, or Python 3.9 or later. The Python package installs a sync client, `HarborClient`, and an async one, `AsyncHarborClient`.

## Authentication

Keep your Harbor API key in the environment, never in code:

```bash
export HARBOR_API_KEY="your-api-key"
```

The examples below read `HARBOR_API_KEY` and pass it to the client as `apiKey` (TypeScript) or `api_key` (Python). It is sent as a bearer token in the `Authorization` header.

Requests go to `http://127.0.0.1:8788`. Set `HARBOR_BASE_URL` to send them somewhere else, such as a sandbox.

## Usage

Create a client once and reuse it.

<!-- setup -->
```ts
import { HarborClient } from "harbor";

const client = new HarborClient({
  baseUrl: process.env.HARBOR_BASE_URL ?? "http://127.0.0.1:8788",
  apiKey: process.env.HARBOR_API_KEY,
});
```

<!-- setup -->
```python
import json
import os

from harbor import HarborClient

client = HarborClient(
    base_url=os.environ.get("HARBOR_BASE_URL") or "http://127.0.0.1:8788",
    api_key=os.environ.get("HARBOR_API_KEY"),
)
```

### Create an order

```ts
const order = await client.orders.create({ customer_id: "customer_1" });
console.log(JSON.stringify(order, null, 2));
```

```python
order = client.orders.create(customer_id="customer_1")
print(json.dumps(order, indent=2, default=lambda model: model.to_dict()))
```

Output:

```json
{
  "id": "order_6",
  "customer_id": "customer_1",
  "status": "paid",
  "total": 1,
  "created_at": "2026-08-20T12:00:00Z"
}
```

### Fetch an order

```ts
const order = await client.orders.get("order_1");
console.log(JSON.stringify(order, null, 2));
```

```python
order = client.orders.get("order_1")
print(json.dumps(order, indent=2, default=lambda model: model.to_dict()))
```

Output:

```json
{
  "id": "order_1",
  "customer_id": "customer_id_1",
  "status": "paid",
  "total": 1,
  "created_at": "created_at_1"
}
```

### Async

`AsyncHarborClient` has the same methods. Await each call.

```python
import asyncio
import json
import os

from harbor import AsyncHarborClient

async def main() -> None:
    async with AsyncHarborClient(
        base_url=os.environ.get("HARBOR_BASE_URL") or "http://127.0.0.1:8788",
        api_key=os.environ.get("HARBOR_API_KEY"),
    ) as client:
        order = await client.orders.create(customer_id="customer_1")
        print(json.dumps(order, indent=2, default=lambda model: model.to_dict()))

asyncio.run(main())
```

Output:

```json
{
  "id": "order_6",
  "customer_id": "customer_1",
  "status": "paid",
  "total": 1,
  "created_at": "2026-08-20T12:00:00Z"
}
```

## Pagination

List methods return one page. `paginate()` walks every page and yields one row at a time, so memory stays flat however long the list is. Python's `paginate()` is a plain iterator (an async iterator on `AsyncHarborClient`).

This walks `GET /v1/orders`:

```ts
const ids: unknown[] = [];
for await (const order of client.orders.paginate()) {
  ids.push(order.id);
}
console.log(JSON.stringify(ids));
```

```python
ids = [order["id"] for order in client.orders.paginate()]
print(json.dumps(ids))
```

Output:

```json
["order_1","order_2","order_3","order_4","order_5"]
```

## Errors

Every failed call throws (TypeScript) or raises (Python) a subclass of `ApiError`. Each carries `status`, `code` (the API's error code), `requestId` (`request_id` in Python) and the parsed `body`.

| Status | Class | When |
| --- | --- | --- |
| 400 | `BadRequestError` | The request was malformed. `err.param` names the field when the API says. |
| 401 | `AuthenticationError` | The API key is missing or wrong. |
| 403 | `ForbiddenError` | The key is valid but not allowed to do this. |
| 404 | `NotFoundError` | The resource does not exist. |
| 409 | `ConflictError` | The request conflicts with the current state. Retried when safe. |
| 422 | `UnprocessableEntityError` | A field failed validation. `err.param` names it. |
| 429 | `RateLimitError` | Too many requests. `retryAfter` holds the wait when the API sends one. |
| 5xx | `InternalServerError` | The API failed. Retried when safe. |
| none | `ApiConnectionError` | The network failed before a response arrived. |
| none | `TimeoutError` | The request ran past its timeout. |

A lookup for an id that does not exist:

```ts
import { ApiError } from "harbor";

try {
  await client.customers.get("missing_customer");
} catch (err) {
  if (!(err instanceof ApiError)) throw err;
  console.log(JSON.stringify({ error: err.name, status: err.status }));
}
```

```python
from harbor import ApiError

try:
    client.customers.get("missing_customer")
except ApiError as err:
    print(json.dumps({"error": type(err).__name__, "status": err.status}))
```

Output:

```json
{"error":"NotFoundError","status":404}
```

### Request IDs

The `x-request-id` response header is kept on every error as `requestId` (`request_id` in Python). Quote it when you report a failed call to the Harbor team.

## Retries and timeouts

Reads, and writes the spec marks idempotent, are retried twice by default on a connection error, 408, 409, 429 or 5xx, with exponential backoff that honors `Retry-After`. Any other write goes out once unless it carries an idempotency key, because replaying it could act twice.

The default timeout is 80 seconds per attempt: `timeout` is in milliseconds in TypeScript and in seconds in Python. Set both on the client, or per call.

```ts
import { HarborClient } from "harbor";

const client = new HarborClient({
  baseUrl: process.env.HARBOR_BASE_URL ?? "http://127.0.0.1:8788",
  apiKey: process.env.HARBOR_API_KEY,
  maxRetries: 4,
  timeout: 20_000,
});
const order = await client.orders.get("order_1", { timeout: 5_000 });
console.log(JSON.stringify(order, null, 2));
```

```python
import json
import os

from harbor import HarborClient

client = HarborClient(
    base_url=os.environ.get("HARBOR_BASE_URL") or "http://127.0.0.1:8788",
    api_key=os.environ.get("HARBOR_API_KEY"),
    max_retries=4,
    timeout=20.0,
)
order = client.orders.get("order_1", timeout=5.0)
print(json.dumps(order, indent=2, default=lambda model: model.to_dict()))
```

Output:

```json
{
  "id": "order_1",
  "customer_id": "customer_id_1",
  "status": "paid",
  "total": 1,
  "created_at": "created_at_1"
}
```

## Command line

The npm package installs a `harbor` command with the same resources and methods, in kebab-case. Path ids are positional, in path order; the body goes in `--data` or field flags. `--json` prints one JSON value, `--jsonl` prints one row per line for lists, and `harbor <resource> --help` lists every command with its flags. `harbor help exit-codes` lists the exit codes.

The CLI reads its key from `HARBOR_API_KEY` and its base URL from `HARBOR_BASE_URL`, or from a profile `harbor auth login` saves. [`CLI.md`](CLI.md) is the full reference.

```sh
harbor orders create --data '{"customer_id":"customer_1"}' --json
```

Output:

```json
{"id":"order_6","customer_id":"customer_1","status":"paid","total":1,"created_at":"2026-08-20T12:00:00Z"}
```

Shell completion: `harbor completion bash` (also `zsh`, `fish`, `powershell`).

## AI agents

The package exports an MCP tool module, `harbor/mcp`, with two tools, `search` over the operation catalog and `execute` to run code against the SDK. Agents that read files should start with `AGENTS.md`, the skills in `skills/`, and `llms.txt`.

## Advanced

### Raw methods

Resource methods are the primary surface. `client.raw` keeps the positional operation methods for exact wire-level integration; positional body and query bags are not part of the resource API.

### Response validation

By default methods return the decoded JSON body. In Python, pass `validate=True` or `strict_response_validation=True` and responses parse into exported Pydantic v2 models; unknown response fields are kept, and strict mode rejects coercion.

Pass `validate: true` (TypeScript) or `validate=True` (Python) to the constructor and every JSON response is checked against the spec's success schema; a missing required field or a retyped value throws `ValidationError` naming the path. Unknown extra fields pass. Streams, GraphQL, and responses with a vendor-specific success media type are not validated.

## Reference

Every method, with parameters, return type, errors and an example in each language: [`api.md`](api.md). One page per resource:

| Resource | Methods |
| --- | --- |
| [`customers`](reference/customers.md) | `list`, `create`, `get`, `update` |
| [`health`](reference/health.md) | `get` |
| [`orders`](reference/orders.md) | `list`, `create`, `get` |
| [`ordersItems`](reference/orders-items.md) | `list`, `add` |
| [`shipments`](reference/shipments.md) | `create`, `get` |

## Versioning

This package follows semantic versioning. A change that can break your code, such as a removed or renamed method, a newly required parameter, or a narrowed type, ships in a new major version and is listed in [`CHANGELOG.md`](CHANGELOG.md). New operations and optional fields ship in minor versions.

This is version 0.1.0, built from Harbor 2026-08.

## Maintainers

[`MAINTAINING.md`](MAINTAINING.md) explains how this package is regenerated, checked and released. The Go module in `go/` is gated by gofmt, go vet, go build and go test when the package is generated.
