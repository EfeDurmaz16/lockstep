echo '{"enabled":true,"archived":false,"deleted_at":null}' |  \
  http POST 'https://api.example.com/v1/flags' \
    Authorization:'Bearer sk_test_123' \
    Content-Type:application/json
