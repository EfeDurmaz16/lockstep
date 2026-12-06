echo '{"handle":"ada","age":36,"admin":false,"score":0.5,"tags":["math","poetry"],"address":{"city":"London","zip":"W1"},"bio":"","spouse":null,"langs":[{"code":"en"}],"rank":-1}' |  \
  http POST 'https://api.example.com/v1/profiles' \
    Authorization:'Bearer sk_test_123' \
    Content-Type:application/json
