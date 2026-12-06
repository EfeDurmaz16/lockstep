import httpx

response = httpx.request(
    "DELETE",
    "https://api.example.com/v1/batch",
    headers={"Authorization": "Bearer sk_test_123", "Content-Type": "application/json"},
    json={
        "ids": ["a", "b", "c"]
    },
)

print(response.text)
