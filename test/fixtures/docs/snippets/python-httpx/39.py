import httpx

response = httpx.request(
    "POST",
    "https://api.example.com/v2/orders/ord_9/items",
    headers={"Authorization": "Bearer sk_test_123", "Content-Type": "application/json"},
    json={
        "sku": "X",
        "quantity": 1,
        "options": {
            "gift": True
        }
    },
)

print(response.text)
