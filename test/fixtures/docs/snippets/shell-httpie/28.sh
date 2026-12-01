echo '{"first-name":"Ada","has space":true,"class":"x","default":1}' |  \
  http POST 'https://api.example.com/v1/contacts' \
    Content-Type:application/json
