echo '{"ids":["a","b","c"]}' |  \
  http DELETE 'https://api.example.com/v1/batch' \
    Authorization:'Bearer sk_test_123' \
    Content-Type:application/json
