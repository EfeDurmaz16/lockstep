import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "{\"sku\":\"X\",\"quantity\":1,\"options\":{\"gift\":true}}"

headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/json"
}

conn.request("POST", "/v2/orders/ord_9/items", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
