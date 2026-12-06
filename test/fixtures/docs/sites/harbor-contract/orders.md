# Orders

Written for test/docs-report.test.ts: fence contracts and hosts. Every block targets examples/harbor/openapi.yaml.

## Create an order with a status the API refuses

The status below is wrong on purpose: the page shows what the API refuses.

```bash lockstep: expect-fails
curl -X POST https://api.harbor.test/v1/orders \
  -H "Authorization: Bearer $HARBOR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"customer_id": "cus_1", "status": "pending"}'
```

## Marked as refused, but correct

```bash lockstep: expect-fails
curl -X POST https://api.harbor.test/v1/orders \
  -H "Authorization: Bearer $HARBOR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"customer_id": "cus_1", "status": "paid"}'
```

## Your own server

Your webhook handler runs on your machine; this request is not to the API.

```bash
curl -X POST http://localhost:3000/webhooks/harbor -d '{"bogus_field": 1}'
```

## Get an order

```bash
curl https://api.harbor.test/v1/orders/ord_1 -H "Authorization: Bearer $HARBOR_API_KEY"
```
