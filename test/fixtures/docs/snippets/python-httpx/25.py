import httpx

response = httpx.request(
    "PATCH",
    "https://api.example.com/v1/documents/doc_1",
    headers={"Authorization": "Bearer sk_test_123", "If-Match": "\"etag-1\"", "Content-Type": "application/json"},
    json={
        "title": "New"
    },
)

print(response.text)
