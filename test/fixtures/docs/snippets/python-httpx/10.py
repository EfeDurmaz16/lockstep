import httpx

response = httpx.request(
    "PUT",
    "https://api.example.com/v1/customers/cus_123",
    headers={"Authorization": "Bearer sk_test_123", "Content-Type": "application/json"},
    json={
        "name": "Ada",
        "metadata": {
            "tier": "gold",
            "score": 9.5
        }
    },
)

print(response.text)
