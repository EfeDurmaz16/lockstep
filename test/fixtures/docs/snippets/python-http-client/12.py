import http.client

conn = http.client.HTTPSConnection("api.example.com")

headers = {
    "Authorization": "Bearer sk_test_123"
}

conn.request("DELETE", "/v1/customers/cus_123", headers=headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
