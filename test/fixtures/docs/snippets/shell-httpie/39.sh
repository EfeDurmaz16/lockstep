echo '{"sku":"X","quantity":1,"options":{"gift":true}}' |  \
  http POST 'https://api.example.com/v2/orders/ord_9/items' \
    Authorization:'Bearer sk_test_123' \
    Content-Type:application/json
