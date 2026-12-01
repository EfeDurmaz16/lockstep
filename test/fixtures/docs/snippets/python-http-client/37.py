import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "city=Z%C3%BCrich&greeting=gr%C3%BC%C3%9F+dich"

headers = {
    "Content-Type": "application/x-www-form-urlencoded"
}

conn.request("POST", "/v1/locale", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
