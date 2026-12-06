import requests

url = "https://api.example.com/v1/notes"

payload = "line one\nline two"
headers = {
    "Content-Type": "text/plain"
}

response = requests.post(url, data=payload, headers=headers)

print(response.text)
