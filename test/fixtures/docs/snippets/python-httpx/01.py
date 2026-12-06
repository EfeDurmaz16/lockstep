import httpx

response = httpx.request(
    "GET",
    "https://api.example.com/v1/customers",
    headers={"Authorization": "Bearer sk_test_123"},
)

print(response.text)
