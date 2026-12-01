import requests

url = "https://api.example.com/v1/settings"

payload = {
    "theme": "dark",
    "notify": "true"
}
headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/x-www-form-urlencoded"
}

response = requests.put(url, data=payload, headers=headers)

print(response.text)
