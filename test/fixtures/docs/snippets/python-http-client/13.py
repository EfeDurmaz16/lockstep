import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "{\"ids\":[\"a\",\"b\",\"c\"]}"

headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/json"
}

conn.request("DELETE", "/v1/batch", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
