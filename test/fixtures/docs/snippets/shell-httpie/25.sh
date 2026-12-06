echo '{"title":"New"}' |  \
  http PATCH 'https://api.example.com/v1/documents/doc_1' \
    Authorization:'Bearer sk_test_123' \
    If-Match:'"etag-1"' \
    Content-Type:application/json
