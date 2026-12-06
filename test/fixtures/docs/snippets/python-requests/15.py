import requests

url = "https://api.example.com/v1/tokens"

payload = {
    "grant_type": "client_credentials",
    "scope": "read write"
}
headers = {
    "Content-Type": "application/x-www-form-urlencoded"
}

response = requests.post(url, data=payload, headers=headers)

print(response.text)
