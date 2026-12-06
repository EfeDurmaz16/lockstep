echo '{"value":3.14,"delta":-2,"zero":0,"big":15000000000}' |  \
  http POST 'https://api.example.com/v1/measurements' \
    Content-Type:application/json
