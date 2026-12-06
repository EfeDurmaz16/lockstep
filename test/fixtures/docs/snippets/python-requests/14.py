import requests

url = "https://api.example.com/v1/files/file_1"

headers = {
    "Authorization": "Bearer sk_test_123"
}

response = requests.head(url, headers=headers)

print(response.text)
