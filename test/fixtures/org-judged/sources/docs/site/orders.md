# Orders

Written for test/org-judged-sources-docs.test.ts. Every block targets ../harbor.yaml.

## Create an order

The status below is one the API refuses: the docs are wrong here.

```bash
curl -X POST https://api.harbor.test/v1/orders \
  -H "Authorization: Bearer $HARBOR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"customer_id": "cus_1", "status": "pending"}'
```

## Create an order the API refuses, on purpose

```bash lockstep: expect-fails
curl -X POST https://api.harbor.test/v1/orders \
  -H "Authorization: Bearer $HARBOR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"customer_id": "cus_1", "status": "lost"}'
```

## Get an order

```bash
curl https://api.harbor.test/v1/orders/ord_1 -H "Authorization: Bearer $HARBOR_API_KEY"
```

## List legacy orders (deprecated)

GET /v1/legacy/orders still answers, with the old shape.

## Cancel an order

Deprecated: DELETE /v1/orders/{id} is replaced by POST /v1/orders/{id}/cancel.

This is not deprecated: GET /v1/orders/{id} stays.
