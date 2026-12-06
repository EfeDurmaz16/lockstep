import httpx

response = httpx.request(
    "POST",
    "https://api.example.com/v1/pings",
    headers={"Content-Type": "application/json"},
    json={},
)

print(response.text)
