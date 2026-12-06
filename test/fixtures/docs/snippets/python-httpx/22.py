import httpx

response = httpx.request(
    "GET",
    "https://api.example.com/v1/files/a%20b.txt",
    headers={"Authorization": "Bearer sk_test_123"},
)

print(response.text)
