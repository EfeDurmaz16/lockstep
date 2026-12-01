import requests

url = "https://api.example.com/v1/customers/cus_123"

payload = {
    "name": "Ada",
    "metadata": {
        "tier": "gold",
        "score": 9.5
    }
}
headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/json"
}

response = requests.put(url, json=payload, headers=headers)

print(response.text)
