# Harbor

Lockstep reference environment. Not a customer.

A shop API with bearer auth, cursor pagination, nested line items, nullable phone, order status enums, and four bugs in the published Python SDK.

```text
API
 ↓
published TypeScript   PASS
published Python 0.1.0 FAIL
generated clients      PASS
direct HTTP            PASS
 ↓
13 scenarios
4 findings
patch python-fixed
12/12 green
```

## Known lies in `clients/python/sdk.py`

| Bug | Class | Scenario |
| --- | --- | --- |
| `getCustomer` sets `email` to null | deserialization | get-customer |
| `getOrder` renames `status` to `state` | schema | get-order |
| `listOrders` drops `cursor` | pagination | list-orders-page-2 |
| `createShipment` posts `/v1/shipment` | transport | create-shipment |

## Run

```bash
pnpm build
node dist/src/cli.js demo-harbor
```

Token: `harbor_test_key`
