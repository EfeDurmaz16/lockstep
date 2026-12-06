import requests

url = "https://api.example.com/v1/invoices"

querystring = {"status": "open", "limit": "5"}

headers = {
    "Accept": "application/json",
    "User-Agent": "docs-example/1.0"
}

response = requests.get(url, headers=headers, params=querystring)

print(response.text)
