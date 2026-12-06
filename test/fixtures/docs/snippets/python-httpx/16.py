import httpx

response = httpx.request(
    "POST",
    "https://api.example.com/v1/forms",
    headers={"Authorization": "Bearer sk_test_123", "Content-Type": "application/x-www-form-urlencoded"},
    data={
        "expr": "a&b=c+d",
        "name": "x"
    },
)

print(response.text)
