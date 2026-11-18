# Get an order

## GET /v1/orders/{id}

Plant A2: the live API now sends state instead of status; the spec and this page still say status.

```bash
curl https://api.harbor.test/v1/orders/ord_3 -H "Authorization: Bearer $HARBOR_API_KEY"
```

```json
{"id": "ord_3", "customer_id": "cus_1", "status": "paid", "total": 1200, "created_at": "2026-08-20T12:00:00Z"}
```
