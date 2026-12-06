import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "[{\"type\":\"a\"},{\"type\":\"b\",\"n\":2}]"

headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/json"
}

conn.request("POST", "/v1/events", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
