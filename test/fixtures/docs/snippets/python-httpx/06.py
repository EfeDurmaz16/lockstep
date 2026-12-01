import httpx

response = httpx.request(
    "POST",
    "https://api.example.com/v1/orders",
    headers={"Authorization": "Bearer sk_test_123", "Content-Type": "application/json"},
    json={
        "customer": "cus_123",
        "items": [{
            "sku": "A-1",
            "quantity": 2
        }, {
            "sku": "B-2",
            "quantity": 1
        }],
        "paid": False,
        "note": None,
        "total": 1999
    },
)

print(response.text)
