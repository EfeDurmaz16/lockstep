import requests

url = "https://api.example.com/v1/me"

headers = {
    "Authorization": "Bearer sk_test_123",
    "Accept": "application/json",
    "Accept-Language": "en-US",
    "X-Api-Version": "2024-01-01",
    "Cache-Control": "no-cache"
}

response = requests.get(url, headers=headers)

print(response.text)
