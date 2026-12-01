import requests

url = "https://api.example.com/v1/batch"

payload = {
    "ids": ["a", "b", "c"]
}
headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/json"
}

response = requests.delete(url, json=payload, headers=headers)

print(response.text)
