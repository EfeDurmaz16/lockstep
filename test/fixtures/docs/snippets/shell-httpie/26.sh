echo '{"a":{"b":{"c":{"d":"deep"}}},"list":[[1,2],[3]]}' |  \
  http POST 'https://api.example.com/v1/deep' \
    Content-Type:application/json
