import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "{\"enabled\":true,\"archived\":false,\"deleted_at\":null}"

headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/json"
}

conn.request("POST", "/v1/flags", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
