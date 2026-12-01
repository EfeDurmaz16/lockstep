echo '{"url":"https://hooks.example.com/x?a=1&b=2","html":"</script><b>hi</b>"}' |  \
  http POST 'https://api.example.com/v1/webhooks' \
    Authorization:'Bearer sk_test_123' \
    Content-Type:application/json
