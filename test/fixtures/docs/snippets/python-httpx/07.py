import httpx

response = httpx.request(
    "POST",
    "https://api.example.com/v1/notes",
    headers={"Content-Type": "application/json"},
    json={
        "text": "She said \"hi\"\nthen left\ttab",
        "path": "C:\\Users\\ada"
    },
)

print(response.text)
