import httpx

response = httpx.request(
    "POST",
    "https://api.example.com/v1/events",
    headers={"Authorization": "Bearer sk_test_123", "Content-Type": "application/json"},
    json=[{
        "type": "a"
    }, {
        "type": "b",
        "n": 2
    }],
)

print(response.text)
