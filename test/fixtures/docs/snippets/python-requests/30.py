import requests

url = "https://api.example.com/v1/sessions"

querystring = {"all": "true"}

headers = {
    "Authorization": "Bearer sk_test_123"
}

response = requests.delete(url, headers=headers, params=querystring)

print(response.text)
