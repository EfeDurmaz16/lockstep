require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/orders")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Post.new(url)
request["Authorization"] = 'Bearer sk_test_123'
request["Content-Type"] = 'application/json'
request.body = "{\"customer\":\"cus_123\",\"items\":[{\"sku\":\"A-1\",\"quantity\":2},{\"sku\":\"B-2\",\"quantity\":1}],\"paid\":false,\"note\":null,\"total\":1999}"

response = http.request(request)
puts response.read_body
