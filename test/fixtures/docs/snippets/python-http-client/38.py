import http.client

conn = http.client.HTTPSConnection("api.example.com")

headers = {
    "Authorization": "Basic dXNlcjpwYXNz"
}

conn.request("GET", "/v1/me", headers=headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
