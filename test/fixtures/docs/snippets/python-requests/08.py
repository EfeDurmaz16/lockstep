import requests

url = "https://api.example.com/v1/notes"

payload = {
    "text": "café 日本 🚀",
    "lang": "fr"
}
headers = {
    "Content-Type": "application/json"
}

response = requests.post(url, json=payload, headers=headers)

print(response.text)
