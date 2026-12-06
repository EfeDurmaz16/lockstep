# Harbor API with curl

Every request goes to `https://api.harbor.test` with a bearer token.

## Get an order

```bash
curl https://api.harbor.test/v1/orders/ord_1 -H "Authorization: Bearer $HARBOR_API_KEY"
```

```json
{"id": "ord_1", "customer_id": "cus_1", "status": "paid", "total": 1200, "created_at": "2026-08-20T12:00:00Z"}
```

## List paid orders

```bash
curl "https://api.harbor.test/v1/orders?status=paid&limit=10" -H "Authorization: Bearer $HARBOR_API_KEY"
```

## Create an order

```bash
curl -X POST https://api.harbor.test/v1/orders \
  -H "Authorization: Bearer $HARBOR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"customer_id": "cus_1", "status": "draft"}'
```

## Create a customer

```bash
curl -X POST https://api.harbor.test/v1/customers \
  -H "Authorization: Bearer $HARBOR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"email": "ada@example.com", "name": "Ada Lovelace"}'
```

## Rename a customer

```bash
curl -X PATCH https://api.harbor.test/v1/customers/cus_1 \
  -H "Authorization: Bearer $HARBOR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name": "Ada King"}'
```

## List the items of an order

```bash
curl https://api.harbor.test/v1/orders/ord_1/items -H "Authorization: Bearer $HARBOR_API_KEY"
```

## Add an item

```bash
curl -X POST https://api.harbor.test/v1/orders/ord_1/items \
  -H "Authorization: Bearer $HARBOR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"sku": "sku_1", "quantity": 2}'
```

<!-- control-slot -->
