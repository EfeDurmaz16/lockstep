import httpx

response = httpx.request(
    "POST",
    "https://api.example.com/v1/messages",
    headers={"Authorization": "Bearer sk_test_123", "Content-Type": "text/plain"},
    content="hello world",
)

print(response.text)
