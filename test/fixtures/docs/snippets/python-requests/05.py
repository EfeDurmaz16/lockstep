import requests

url = "https://api.example.com/v1/customers"

payload = {
    "name": "Ada Lovelace",
    "email": "ada@example.com"
}
headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/json"
}

response = requests.post(url, json=payload, headers=headers)

print(response.text)
