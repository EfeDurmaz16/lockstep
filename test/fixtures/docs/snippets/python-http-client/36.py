import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "{\"name\":\"Grace\"}"

headers = {
    "Idempotency-Key": "idem-123",
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/json"
}

conn.request("PUT", "/v1/customers/cus_9", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
