import http.client

conn = http.client.HTTPSConnection("api.example.com")

headers = {
    "Accept": "application/json",
    "Authorization": "Bearer sk_test_123"
}

conn.request("GET", "/v1/customers?limit=10&starting_after=cus_1", headers=headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
