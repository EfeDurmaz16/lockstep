import httpx

response = httpx.request(
    "PUT",
    "https://api.example.com/v1/customers/cus_9",
    headers={"Idempotency-Key": "idem-123", "Authorization": "Bearer sk_test_123", "Content-Type": "application/json"},
    json={
        "name": "Grace"
    },
)

print(response.text)
