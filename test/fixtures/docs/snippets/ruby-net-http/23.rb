require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/measurements")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Post.new(url)
request["Content-Type"] = 'application/json'
request.body = "{\"value\":3.14,\"delta\":-2,\"zero\":0,\"big\":15000000000}"

response = http.request(request)
puts response.read_body
