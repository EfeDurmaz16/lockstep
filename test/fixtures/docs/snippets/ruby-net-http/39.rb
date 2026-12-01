require 'uri'
require 'net/http'

url = URI("https://api.example.com/v2/orders/ord_9/items")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Post.new(url)
request["Authorization"] = 'Bearer sk_test_123'
request["Content-Type"] = 'application/json'
request.body = "{\"sku\":\"X\",\"quantity\":1,\"options\":{\"gift\":true}}"

response = http.request(request)
puts response.read_body
