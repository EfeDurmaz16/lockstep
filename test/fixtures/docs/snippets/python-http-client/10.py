import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "{\"name\":\"Ada\",\"metadata\":{\"tier\":\"gold\",\"score\":9.5}}"

headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/json"
}

conn.request("PUT", "/v1/customers/cus_123", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
