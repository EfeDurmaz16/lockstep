import httpx

response = httpx.request(
    "POST",
    "https://api.example.com/v1/flags",
    headers={"Authorization": "Bearer sk_test_123", "Content-Type": "application/json"},
    json={
        "enabled": True,
        "archived": False,
        "deleted_at": None
    },
)

print(response.text)
