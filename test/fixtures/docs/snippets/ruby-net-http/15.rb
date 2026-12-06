require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/tokens")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Post.new(url)
request["Content-Type"] = 'application/x-www-form-urlencoded'
request.body = "grant_type=client_credentials&scope=read+write"

response = http.request(request)
puts response.read_body
