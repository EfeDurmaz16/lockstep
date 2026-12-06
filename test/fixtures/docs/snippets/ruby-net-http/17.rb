require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/messages")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Post.new(url)
request["Authorization"] = 'Bearer sk_test_123'
request["Content-Type"] = 'text/plain'
request.body = "hello world"

response = http.request(request)
puts response.read_body
