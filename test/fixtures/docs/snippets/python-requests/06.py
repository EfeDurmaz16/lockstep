import requests

url = "https://api.example.com/v1/orders"

payload = {
    "customer": "cus_123",
    "items": [{
        "sku": "A-1",
        "quantity": 2
    }, {
        "sku": "B-2",
        "quantity": 1
    }],
    "paid": False,
    "note": None,
    "total": 1999
}
headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/json"
}

response = requests.post(url, json=payload, headers=headers)

print(response.text)
