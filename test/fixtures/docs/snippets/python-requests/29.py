import requests

url = "https://api.example.com/v1/flags"

payload = {
    "enabled": True,
    "archived": False,
    "deleted_at": None
}
headers = {
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/json"
}

response = requests.post(url, json=payload, headers=headers)

print(response.text)
