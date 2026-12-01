import requests

url = "https://api.example.com/v1/search"

querystring = {"q": "Zürich", "lang": "de"}

headers = {
    "Accept": "application/json"
}

response = requests.get(url, headers=headers, params=querystring)

print(response.text)
