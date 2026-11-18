# Get an order

## GET /v1/orders/{id}

```bash
curl https://api.harbor.test/v1/orders/ord_1 -H "Authorization: Bearer $HARBOR_API_KEY"
```

Response (plant D5: field the schema does not have):

```json
{"id": "ord_1", "customer_id": "cus_1", "status": "paid", "grand_total": 1200, "created_at": "2026-08-20T12:00:00Z"}
```
