echo '{"text":"She said \"hi\"\nthen left\ttab","path":"C:\\Users\\ada"}' |  \
  http POST 'https://api.example.com/v1/notes' \
    Content-Type:application/json
