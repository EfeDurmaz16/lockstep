import httpx

response = httpx.request(
    "HEAD",
    "https://api.example.com/v1/files/file_1",
    headers={"Authorization": "Bearer sk_test_123"},
)

print(response.text)
