import httpx

response = httpx.request(
    "HEAD",
    "https://api.example.com/v1/health",
    params={"verbose": "1"},
)

print(response.text)
