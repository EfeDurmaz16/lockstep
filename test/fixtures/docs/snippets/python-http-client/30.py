import http.client

conn = http.client.HTTPSConnection("api.example.com")

headers = {
    "Authorization": "Bearer sk_test_123"
}

conn.request("DELETE", "/v1/sessions?all=true", headers=headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
