import httpx

response = httpx.request(
    "POST",
    "https://api.example.com/v1/tokens",
    headers={"Content-Type": "application/x-www-form-urlencoded"},
    data={
        "grant_type": "client_credentials",
        "scope": "read write"
    },
)

print(response.text)
