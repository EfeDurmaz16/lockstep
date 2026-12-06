import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "theme=dark&notify=true"

headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/x-www-form-urlencoded"
}

conn.request("PUT", "/v1/settings", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
