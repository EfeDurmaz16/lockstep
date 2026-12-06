import httpx

response = httpx.request(
    "DELETE",
    "https://api.example.com/v1/sessions",
    params={"all": "true"},
    headers={"Authorization": "Bearer sk_test_123"},
)

print(response.text)
