import requests

url = "https://api.example.com/v1/notes"

payload = {
    "text": "She said \"hi\"\nthen left\ttab",
    "path": "C:\\Users\\ada"
}
headers = {
    "Content-Type": "application/json"
}

response = requests.post(url, json=payload, headers=headers)

print(response.text)
