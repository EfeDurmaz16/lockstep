import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "{}"

headers = {
    "Content-Type": "application/json"
}

conn.request("POST", "/v1/pings", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
