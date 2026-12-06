import http.client

conn = http.client.HTTPSConnection("api.example.com")

headers = {
    "Accept": "application/json",
    "User-Agent": "docs-example/1.0"
}

conn.request("GET", "/v1/invoices?status=open&limit=5", headers=headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
