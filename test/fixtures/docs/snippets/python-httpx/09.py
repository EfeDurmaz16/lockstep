import httpx

response = httpx.request(
    "POST",
    "https://api.example.com/v1/templates",
    headers={"Content-Type": "application/json"},
    json={
        "body": "Hello {{name}}, it's ${amount} #{x}",
        "price": "$5"
    },
)

print(response.text)
