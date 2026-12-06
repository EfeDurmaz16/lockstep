require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/notes")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Post.new(url)
request["Content-Type"] = 'text/plain'
request.body = "line one\nline two"

response = http.request(request)
puts response.read_body
