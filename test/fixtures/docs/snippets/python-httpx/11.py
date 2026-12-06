import httpx

response = httpx.request(
    "PATCH",
    "https://api.example.com/v1/customers/cus_123",
    headers={"Authorization": "Bearer sk_test_123", "Content-Type": "application/json"},
    json={
        "email": "new@example.com"
    },
)

print(response.text)
