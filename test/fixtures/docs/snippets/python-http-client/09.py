import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "{\"body\":\"Hello {{name}}, it's ${amount} #{x}\",\"price\":\"$5\"}"

headers = {
    "Content-Type": "application/json"
}

conn.request("POST", "/v1/templates", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
