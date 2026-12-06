import httpx

response = httpx.request(
    "POST",
    "https://api.example.com/v1/deep",
    headers={"Content-Type": "application/json"},
    json={
        "a": {
            "b": {
                "c": {
                    "d": "deep"
                }
            }
        },
        "list": [[1, 2], [3]]
    },
)

print(response.text)
