import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "{\"a\":{\"b\":{\"c\":{\"d\":\"deep\"}}},\"list\":[[1,2],[3]]}"

headers = {
    "Content-Type": "application/json"
}

conn.request("POST", "/v1/deep", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
