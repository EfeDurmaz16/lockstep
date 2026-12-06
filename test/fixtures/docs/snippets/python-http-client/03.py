import http.client

conn = http.client.HTTPSConnection("api.example.com")

headers = {
    "Authorization": "Bearer sk_test_123"
}

conn.request("GET", "/v1/search?q=hello+world&filter=a%26b%3Dc", headers=headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
