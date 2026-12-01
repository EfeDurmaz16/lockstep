import requests

url = "https://api.acme.dev:8443/v2/status"

headers = {
    "Accept": "application/json"
}

response = requests.get(url, headers=headers)

print(response.text)
