echo '{"lines":[{"id":"l1","qty":1,"tags":["red","xl"]},{"id":"l2","qty":3,"tags":[]}]}' |  \
  http POST 'https://api.example.com/v1/carts' \
    Content-Type:application/json
