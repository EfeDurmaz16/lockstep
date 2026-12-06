import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "{\"customer\":\"cus_123\",\"items\":[{\"sku\":\"A-1\",\"quantity\":2},{\"sku\":\"B-2\",\"quantity\":1}],\"paid\":false,\"note\":null,\"total\":1999}"

headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/json"
}

conn.request("POST", "/v1/orders", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
