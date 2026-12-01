import httpx

response = httpx.request(
    "DELETE",
    "https://api.example.com/v1/customers/cus_123",
    headers={"Authorization": "Bearer sk_test_123"},
)

print(response.text)
