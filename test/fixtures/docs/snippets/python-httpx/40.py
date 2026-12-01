import httpx

response = httpx.request(
    "POST",
    "https://api.example.com/v1/profiles",
    headers={"Authorization": "Bearer sk_test_123", "Content-Type": "application/json"},
    json={
        "handle": "ada",
        "age": 36,
        "admin": False,
        "score": 0.5,
        "tags": ["math", "poetry"],
        "address": {
            "city": "London",
            "zip": "W1"
        },
        "bio": "",
        "spouse": None,
        "langs": [{
            "code": "en"
        }],
        "rank": -1
    },
)

print(response.text)
