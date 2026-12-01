import httpx

response = httpx.request(
    "GET",
    "https://api.example.com/v1/search",
    params={"q": "Zürich", "lang": "de"},
    headers={"Accept": "application/json"},
)

print(response.text)
