require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/deep")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Post.new(url)
request["Content-Type"] = 'application/json'
request.body = "{\"a\":{\"b\":{\"c\":{\"d\":\"deep\"}}},\"list\":[[1,2],[3]]}"

response = http.request(request)
puts response.read_body
