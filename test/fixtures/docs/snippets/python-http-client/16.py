import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "expr=a%26b%3Dc%2Bd&name=x"

headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/x-www-form-urlencoded"
}

conn.request("POST", "/v1/forms", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
