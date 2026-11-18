# Orders

## Create an order (plant D4: enum value the spec does not allow)

```bash
curl -X POST https://api.harbor.test/v1/orders \
  -H "Authorization: Bearer $HARBOR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"customer_id": "cus_1", "status": "pending"}'
```
