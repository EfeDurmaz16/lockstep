import requests

url = "https://api.example.com/v1/webhooks"

payload = {
    "url": "https://hooks.example.com/x?a=1&b=2",
    "html": "</script><b>hi</b>"
}
headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/json"
}

response = requests.post(url, json=payload, headers=headers)

print(response.text)
