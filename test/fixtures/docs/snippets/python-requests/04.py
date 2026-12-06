import requests

url = "https://api.example.com/v1/customers/cus_123"

headers = {
    "X-Request-Id": "req-42"
}

response = requests.get(url, headers=headers)

print(response.text)
