import requests

url = "https://api.example.com/v1/customers"

headers = {
    "Authorization": "Bearer sk_test_123"
}

response = requests.get(url, headers=headers)

print(response.text)
