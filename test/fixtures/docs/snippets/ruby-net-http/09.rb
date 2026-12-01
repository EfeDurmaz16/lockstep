require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/templates")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Post.new(url)
request["Content-Type"] = 'application/json'
request.body = "{\"body\":\"Hello {{name}}, it's ${amount} \#{x}\",\"price\":\"$5\"}"

response = http.request(request)
puts response.read_body
