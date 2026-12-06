import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "{\"lines\":[{\"id\":\"l1\",\"qty\":1,\"tags\":[\"red\",\"xl\"]},{\"id\":\"l2\",\"qty\":3,\"tags\":[]}]}"

headers = {
    "Content-Type": "application/json"
}

conn.request("POST", "/v1/carts", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
