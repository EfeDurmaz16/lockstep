import http.client

conn = http.client.HTTPSConnection("api.acme.dev:8443")

headers = {
    "Accept": "application/json"
}

conn.request("GET", "/v2/status", headers=headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
