import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "{\"url\":\"https://hooks.example.com/x?a=1&b=2\",\"html\":\"</script><b>hi</b>\"}"

headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/json"
}

conn.request("POST", "/v1/webhooks", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
