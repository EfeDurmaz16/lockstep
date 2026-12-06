require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/settings")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Put.new(url)
request["Authorization"] = 'Bearer sk_test_123'
request["Content-Type"] = 'application/x-www-form-urlencoded'
request.body = "theme=dark&notify=true"

response = http.request(request)
puts response.read_body
