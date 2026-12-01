import http.client

conn = http.client.HTTPSConnection("api.example.com")

conn.request("HEAD", "/v1/health?verbose=1")

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
