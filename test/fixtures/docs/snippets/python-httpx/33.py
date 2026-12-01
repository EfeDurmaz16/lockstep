import httpx

response = httpx.request(
    "GET",
    "https://api.example.com/v1/invoices",
    params={"status": "open", "limit": "5"},
    headers={"Accept": "application/json", "User-Agent": "docs-example/1.0"},
)

print(response.text)
