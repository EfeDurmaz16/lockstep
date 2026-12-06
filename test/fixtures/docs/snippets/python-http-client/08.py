import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "{\"text\":\"café 日本 🚀\",\"lang\":\"fr\"}"

headers = {
    "Content-Type": "application/json"
}

conn.request("POST", "/v1/notes", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
