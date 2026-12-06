echo '{"email":"new@example.com"}' |  \
  http PATCH 'https://api.example.com/v1/customers/cus_123' \
    Authorization:'Bearer sk_test_123' \
    Content-Type:application/json
