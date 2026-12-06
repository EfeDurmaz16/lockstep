import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "{\"email\":\"new@example.com\"}"

headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/json"
}

conn.request("PATCH", "/v1/customers/cus_123", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
