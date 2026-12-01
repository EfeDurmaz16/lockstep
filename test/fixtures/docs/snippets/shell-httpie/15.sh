http --form POST 'https://api.example.com/v1/tokens' \
  Content-Type:application/x-www-form-urlencoded \
  grant_type=client_credentials \
  scope='read write'
