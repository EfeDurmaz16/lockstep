import http.client

conn = http.client.HTTPSConnection("api.example.com")

headers = {
    "Accept": "application/json"
}

conn.request("GET", "/v1/search?q=Z%C3%BCrich&lang=de", headers=headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
