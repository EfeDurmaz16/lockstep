import httpx

response = httpx.request(
    "GET",
    "https://api.example.com/v1/search",
    params={"q": "hello world", "filter": "a&b=c"},
    headers={"Authorization": "Bearer sk_test_123"},
)

print(response.text)
