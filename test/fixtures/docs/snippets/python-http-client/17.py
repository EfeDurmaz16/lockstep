import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "hello world"

headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "text/plain"
}

conn.request("POST", "/v1/messages", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
