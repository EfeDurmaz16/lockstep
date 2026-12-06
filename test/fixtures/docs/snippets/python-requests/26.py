import requests

url = "https://api.example.com/v1/deep"

payload = {
    "a": {
        "b": {
            "c": {
                "d": "deep"
            }
        }
    },
    "list": [[1, 2], [3]]
}
headers = {
    "Content-Type": "application/json"
}

response = requests.post(url, json=payload, headers=headers)

print(response.text)
