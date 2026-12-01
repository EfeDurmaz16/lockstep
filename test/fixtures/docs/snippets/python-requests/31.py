import requests

url = "https://api.example.com/v1/health"

querystring = {"verbose": "1"}

response = requests.head(url, params=querystring)

print(response.text)
