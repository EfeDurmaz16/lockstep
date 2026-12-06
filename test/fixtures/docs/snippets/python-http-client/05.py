import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "{\"name\":\"Ada Lovelace\",\"email\":\"ada@example.com\"}"

headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/json"
}

conn.request("POST", "/v1/customers", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
