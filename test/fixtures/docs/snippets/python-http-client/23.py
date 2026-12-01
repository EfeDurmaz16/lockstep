import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "{\"value\":3.14,\"delta\":-2,\"zero\":0,\"big\":15000000000}"

headers = {
    "Content-Type": "application/json"
}

conn.request("POST", "/v1/measurements", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
