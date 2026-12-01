require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/contacts")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Post.new(url)
request["Content-Type"] = 'application/json'
request.body = "{\"first-name\":\"Ada\",\"has space\":true,\"class\":\"x\",\"default\":1}"

response = http.request(request)
puts response.read_body
