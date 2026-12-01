import requests

url = "https://api.example.com/v1/measurements"

payload = {
    "value": 3.14,
    "delta": -2,
    "zero": 0,
    "big": 15000000000
}
headers = {
    "Content-Type": "application/json"
}

response = requests.post(url, json=payload, headers=headers)

print(response.text)
