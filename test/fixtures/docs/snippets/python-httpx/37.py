import httpx

response = httpx.request(
    "POST",
    "https://api.example.com/v1/locale",
    headers={"Content-Type": "application/x-www-form-urlencoded"},
    data={
        "city": "Zürich",
        "greeting": "grüß dich"
    },
)

print(response.text)
