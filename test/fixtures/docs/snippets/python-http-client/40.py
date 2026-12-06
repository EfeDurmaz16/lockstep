import http.client

conn = http.client.HTTPSConnection("api.example.com")

payload = "{\"handle\":\"ada\",\"age\":36,\"admin\":false,\"score\":0.5,\"tags\":[\"math\",\"poetry\"],\"address\":{\"city\":\"London\",\"zip\":\"W1\"},\"bio\":\"\",\"spouse\":null,\"langs\":[{\"code\":\"en\"}],\"rank\":-1}"

headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/json"
}

conn.request("POST", "/v1/profiles", payload, headers)

res = conn.getresponse()
data = res.read()

print(data.decode("utf-8"))
