import requests

url = "https://api.example.com/v1/me"

headers = {
    "Authorization": "Basic dXNlcjpwYXNz"
}

response = requests.get(url, headers=headers)

print(response.text)
