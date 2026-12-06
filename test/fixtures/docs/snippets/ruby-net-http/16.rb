require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/forms")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Post.new(url)
request["Authorization"] = 'Bearer sk_test_123'
request["Content-Type"] = 'application/x-www-form-urlencoded'
request.body = "expr=a%26b%3Dc%2Bd&name=x"

response = http.request(request)
puts response.read_body
