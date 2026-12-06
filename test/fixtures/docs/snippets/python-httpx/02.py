import httpx

response = httpx.request(
    "GET",
    "https://api.example.com/v1/customers",
    params={"limit": "10", "starting_after": "cus_1"},
    headers={"Accept": "application/json", "Authorization": "Bearer sk_test_123"},
)

print(response.text)
