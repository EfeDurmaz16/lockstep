import httpx

response = httpx.request(
    "POST",
    "https://api.example.com/v1/notes",
    headers={"Content-Type": "application/json"},
    json={
        "text": "café 日本 🚀",
        "lang": "fr"
    },
)

print(response.text)
