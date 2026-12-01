echo 'hello world' |  \
  http POST 'https://api.example.com/v1/messages' \
    Authorization:'Bearer sk_test_123' \
    Content-Type:text/plain
