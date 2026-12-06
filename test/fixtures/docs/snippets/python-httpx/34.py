import httpx

response = httpx.request(
    "POST",
    "https://api.example.com/v1/carts",
    headers={"Content-Type": "application/json"},
    json={
        "lines": [{
            "id": "l1",
            "qty": 1,
            "tags": ["red", "xl"]
        }, {
            "id": "l2",
            "qty": 3,
            "tags": []
        }]
    },
)

print(response.text)
