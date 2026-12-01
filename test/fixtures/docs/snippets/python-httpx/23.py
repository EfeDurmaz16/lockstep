import httpx

response = httpx.request(
    "POST",
    "https://api.example.com/v1/measurements",
    headers={"Content-Type": "application/json"},
    json={
        "value": 3.14,
        "delta": -2,
        "zero": 0,
        "big": 15000000000
    },
)

print(response.text)
