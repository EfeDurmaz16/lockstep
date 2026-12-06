import httpx

response = httpx.request(
    "POST",
    "https://api.example.com/v1/customers",
    headers={"Authorization": "Bearer sk_test_123", "Content-Type": "application/json"},
    json={
        "name": "Ada Lovelace",
        "email": "ada@example.com"
    },
)

print(response.text)
