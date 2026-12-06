import httpx

response = httpx.request(
    "POST",
    "https://api.example.com/v1/contacts",
    headers={"Content-Type": "application/json"},
    json={
        "first-name": "Ada",
        "has space": True,
        "class": "x",
        "default": 1
    },
)

print(response.text)
