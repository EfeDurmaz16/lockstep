echo '{"name":"Ada","metadata":{"tier":"gold","score":9.5}}' |  \
  http PUT 'https://api.example.com/v1/customers/cus_123' \
    Authorization:'Bearer sk_test_123' \
    Content-Type:application/json
