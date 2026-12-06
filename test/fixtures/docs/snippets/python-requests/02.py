import requests

url = "https://api.example.com/v1/customers"

querystring = {"limit": "10", "starting_after": "cus_1"}

headers = {
    "Accept": "application/json",
    "Authorization": "Bearer sk_test_123"
}

response = requests.get(url, headers=headers, params=querystring)

print(response.text)
