import http.client

conn = http.client.HTTPSConnection("api.example.com")

headers = {
    "Authorization": "Bearer sk_test_123"
}

conn.request("GET", "/v1/files/a%20b.txt", headers=headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
