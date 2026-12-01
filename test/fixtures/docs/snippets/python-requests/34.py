import requests

url = "https://api.example.com/v1/carts"

payload = {
    "lines": [{
        "id": "l1",
        "qty": 1,
        "tags": ["red", "xl"]
    }, {
        "id": "l2",
        "qty": 3,
        "tags": []
    }]
}
headers = {
    "Content-Type": "application/json"
}

response = requests.post(url, json=payload, headers=headers)

print(response.text)
