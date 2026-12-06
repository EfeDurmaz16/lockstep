import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "grant_type=client_credentials&scope=read+write"

headers = {
    "Content-Type": "application/x-www-form-urlencoded"
}

conn.request("POST", "/v1/tokens", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
