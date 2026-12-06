import requests

url = "https://api.example.com/v1/locale"

payload = {
    "city": "Zürich",
    "greeting": "grüß dich"
}
headers = {
    "Content-Type": "application/x-www-form-urlencoded"
}

response = requests.post(url, data=payload, headers=headers)

print(response.text)
