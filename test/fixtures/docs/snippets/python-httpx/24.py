import httpx

response = httpx.request(
    "PUT",
    "https://api.example.com/v1/settings",
    headers={"Authorization": "Bearer sk_test_123", "Content-Type": "application/x-www-form-urlencoded"},
    data={
        "theme": "dark",
        "notify": "true"
    },
)

print(response.text)
