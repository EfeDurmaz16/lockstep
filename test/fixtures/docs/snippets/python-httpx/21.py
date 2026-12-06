import httpx

response = httpx.request(
    "GET",
    "https://api.acme.dev:8443/v2/status",
    headers={"Accept": "application/json"},
)

print(response.text)
