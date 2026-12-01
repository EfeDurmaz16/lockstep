import httpx

response = httpx.request(
    "POST",
    "https://api.example.com/v1/notes",
    headers={"Content-Type": "text/plain"},
    content="line one\nline two",
)

print(response.text)
