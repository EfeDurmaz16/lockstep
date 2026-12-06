import http.client

conn = http.client.HTTPSConnection("api.example.com")

headers = {
    "Authorization": "Bearer sk_test_123"
}

conn.request("HEAD", "/v1/files/file_1", headers=headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
