import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "{\"first-name\":\"Ada\",\"has space\":true,\"class\":\"x\",\"default\":1}"

headers = {
    "Content-Type": "application/json"
}

conn.request("POST", "/v1/contacts", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
