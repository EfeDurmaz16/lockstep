import requests

url = "https://api.example.com/v1/customers/cus_9"

payload = {
    "name": "Grace"
}
headers = {
    "Idempotency-Key": "idem-123",
    "Authorization": "Bearer sk_test_123",
    "Content-Type": "application/json"
}

response = requests.put(url, json=payload, headers=headers)

print(response.text)
