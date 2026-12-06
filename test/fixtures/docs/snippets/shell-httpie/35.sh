echo 'line one
line two' |  \
  http POST 'https://api.example.com/v1/notes' \
    Content-Type:text/plain
