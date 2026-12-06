echo '[{"type":"a"},{"type":"b","n":2}]' |  \
  http POST 'https://api.example.com/v1/events' \
    Authorization:'Bearer sk_test_123' \
    Content-Type:application/json
