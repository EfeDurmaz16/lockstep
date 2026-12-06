echo '{"name":"Grace"}' |  \
  http PUT 'https://api.example.com/v1/customers/cus_9' \
    Idempotency-Key:idem-123 \
    Authorization:'Bearer sk_test_123' \
    Content-Type:application/json
