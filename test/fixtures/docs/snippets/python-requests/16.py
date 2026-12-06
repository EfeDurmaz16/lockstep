import requests

url = "https://api.example.com/v1/forms"

payload = {
    "expr": "a&b=c+d",
    "name": "x"
}
headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/x-www-form-urlencoded"
}

response = requests.post(url, data=payload, headers=headers)

print(response.text)
