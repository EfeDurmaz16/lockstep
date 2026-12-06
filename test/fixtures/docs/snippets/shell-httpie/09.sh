echo '{"body":"Hello {{name}}, it'\''s ${amount} #{x}","price":"$5"}' |  \
  http POST 'https://api.example.com/v1/templates' \
    Content-Type:application/json
