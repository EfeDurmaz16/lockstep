import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "{\"title\":\"New\"}"

headers = {
    "Authorization": "Bearer sk_test_123",
    "If-Match": "\"etag-1\"",
    "Content-Type": "application/json"
}

conn.request("PATCH", "/v1/documents/doc_1", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
