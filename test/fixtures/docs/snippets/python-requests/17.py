import requests

url = "https://api.example.com/v1/messages"

payload = "hello world"
headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "text/plain"
}

response = requests.post(url, data=payload, headers=headers)

print(response.text)
