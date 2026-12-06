import requests

url = "https://api.example.com/v1/contacts"

payload = {
    "first-name": "Ada",
    "has space": True,
    "class": "x",
    "default": 1
}
headers = {
    "Content-Type": "application/json"
}

response = requests.post(url, json=payload, headers=headers)

print(response.text)
