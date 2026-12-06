import requests

url = "https://api.example.com/v1/events"

payload = [{
    "type": "a"
}, {
    "type": "b",
    "n": 2
}]
headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/json"
}

response = requests.post(url, json=payload, headers=headers)

print(response.text)
