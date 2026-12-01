import requests

url = "https://api.example.com/v2/orders/ord_9/items"

payload = {
    "sku": "X",
    "quantity": 1,
    "options": {
        "gift": True
    }
}
headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/json"
}

response = requests.post(url, json=payload, headers=headers)

print(response.text)
