echo '{"name":"Ada Lovelace","email":"ada@example.com"}' |  \
  http POST 'https://api.example.com/v1/customers' \
    Authorization:'Bearer sk_test_123' \
    Content-Type:application/json
