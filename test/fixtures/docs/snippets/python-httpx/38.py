import httpx

response = httpx.request(
    "GET",
    "https://api.example.com/v1/me",
    headers={"Authorization": "Basic dXNlcjpwYXNz"},
)

print(response.text)
