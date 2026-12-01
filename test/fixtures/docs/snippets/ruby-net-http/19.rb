require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/events")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Post.new(url)
request["Authorization"] = 'Bearer sk_test_123'
request["Content-Type"] = 'application/json'
request.body = "[{\"type\":\"a\"},{\"type\":\"b\",\"n\":2}]"

response = http.request(request)
puts response.read_body
