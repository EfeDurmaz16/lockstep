# Harbor

Lockstep reference environment. Not a customer. A shop API with auth, pagination, nested resources, and known published-client bugs.

- Version: 2026-08
- Base URL: http://127.0.0.1:8788
- Auth: bearer
- Operations: 12

## Use

Install from this folder. Token is `LOCKSTEP_TOKEN`. Do not put it in this file.

```bash
pnpm add ./
```

### TypeScript

```ts
import { HarborClient } from "./sdk.js";

const client = new HarborClient({
  baseUrl: process.env.LOCKSTEP_BASE_URL ?? "http://127.0.0.1:8788",
  token: process.env.LOCKSTEP_TOKEN,
});
const row = await client.customers.get("customer_1");
```

Expected output:

```json
{
  "id": "customer_1",
  "email": "user1@example.com",
  "name": "name_1",
  "phone": "phone_1",
  "created_at": "created_at_1"
}
```

### Python

```python
import os
from sdk import HarborClient

client = HarborClient(os.environ.get("LOCKSTEP_BASE_URL") or "http://127.0.0.1:8788", token=os.environ.get("LOCKSTEP_TOKEN"))
row = client.customers.get("customer_1")
```

The default import is sync. `AsyncHarborClient` is the async client. Both share types and both pass `lockstep check`.

Expected output:

```json
{
  "id": "customer_1",
  "email": "user1@example.com",
  "name": "name_1",
  "phone": "phone_1",
  "created_at": "created_at_1"
}
```

### Go (unrunnable)

Generated Go is outside the conformance guarantee.

```go
// unrunnable
package main
// HarborClient is generated in sdk.go. This example is not executed.
```

## Ownership

You own this folder. Nothing here requires calling Lockstep. Token is `LOCKSTEP_TOKEN`. Do not commit it.

## Regenerate

Keep `openapi.yaml` and `lockstep.yaml` in this folder.

```bash
lockstep generate
```

That rewrites the surfaces in place. Review the diff. Then `lockstep check`.

## Maintenance

On every spec change:

1. Update `openapi.yaml`.
2. `lockstep generate`
3. `lockstep check` proves the four claims against a reference server built from that spec.
4. `lockstep diff --observe` records predicted drift.
5. `lockstep audit` compares published clients to live HTTP after adapters are wired.

Copy `ci/lockstep.yml` into `.github/workflows/` to run that loop on every pull request.

## Limits

This kit ships proof. It does not claim to beat a hand-written SDK. Go is generated only and is not executed. `lockstep check` can fail on a real spec. The report names the claim.

## Resources

### customers

- `customers list` - `GET /v1/customers` - List customers
- `customers create` - `POST /v1/customers` - Create a customer
- `customers get` - `GET /v1/customers/{id}` - Fetch a customer
- `customers update` - `PATCH /v1/customers/{id}` - Update a customer

### health

- `health get` - `GET /v1/health` - Liveness

### orders

- `orders list` - `GET /v1/orders` - List orders
- `orders create` - `POST /v1/orders` - Create an order
- `orders get` - `GET /v1/orders/{id}` - Fetch an order
- `orders list` - `GET /v1/orders/{id}/items` - List line items
- `orders items` - `POST /v1/orders/{id}/items` - Add a line item

### shipments

- `shipments create` - `POST /v1/shipments` - Create a shipment
- `shipments get` - `GET /v1/shipments/{id}` - Fetch a shipment

