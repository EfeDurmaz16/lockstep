import http.client

conn = http.client.HTTPSConnection("api.example.com")

headers = {
    "Authorization": "Bearer sk_test_123",
    "Accept": "application/json",
    "Accept-Language": "en-US",
    "X-Api-Version": "2024-01-01",
    "Cache-Control": "no-cache"
}

conn.request("GET", "/v1/me", headers=headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
