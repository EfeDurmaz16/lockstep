import httpx

response = httpx.request(
    "GET",
    "https://api.example.com/v1/customers/cus_123",
    headers={"X-Request-Id": "req-42"},
)

print(response.text)
