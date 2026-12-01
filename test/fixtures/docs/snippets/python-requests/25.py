import requests

url = "https://api.example.com/v1/documents/doc_1"

payload = {
    "title": "New"
}
headers = {
    "Authorization": "Bearer sk_test_123",
    "If-Match": "\"etag-1\"",
    "Content-Type": "application/json"
}

response = requests.patch(url, json=payload, headers=headers)

print(response.text)
