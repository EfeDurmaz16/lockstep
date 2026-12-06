import requests

url = "https://api.example.com/v1/search"

querystring = {"q": "hello world", "filter": "a&b=c"}

headers = {
    "Authorization": "Bearer sk_test_123"
}

response = requests.get(url, headers=headers, params=querystring)

print(response.text)
