import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "line one\nline two"

headers = {
    "Content-Type": "text/plain"
}

conn.request("POST", "/v1/notes", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
