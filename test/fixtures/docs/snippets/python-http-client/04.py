import http.client

conn = http.client.HTTPSConnection("api.example.com")

headers = {
    "X-Request-Id": "req-42"
}

conn.request("GET", "/v1/customers/cus_123", headers=headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
