import requests

url = "https://api.example.com/v1/templates"

payload = {
    "body": "Hello {{name}}, it's ${amount} #{x}",
    "price": "$5"
}
headers = {
    "Content-Type": "application/json"
}

response = requests.post(url, json=payload, headers=headers)

print(response.text)
