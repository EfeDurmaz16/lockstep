import requests

url = "https://api.example.com/v1/customers/cus_123"

payload = {
    "email": "new@example.com"
}
headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/json"
}

response = requests.patch(url, json=payload, headers=headers)

print(response.text)
