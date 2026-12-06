import httpx

response = httpx.request(
    "POST",
    "https://api.example.com/v1/webhooks",
    headers={"Authorization": "Bearer sk_test_123", "Content-Type": "application/json"},
    json={
        "url": "https://hooks.example.com/x?a=1&b=2",
        "html": "</script><b>hi</b>"
    },
)

print(response.text)
