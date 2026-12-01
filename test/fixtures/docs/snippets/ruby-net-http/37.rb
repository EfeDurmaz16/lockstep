require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/locale")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Post.new(url)
request["Content-Type"] = 'application/x-www-form-urlencoded'
request.body = "city=Z%C3%BCrich&greeting=gr%C3%BC%C3%9F+dich"

response = http.request(request)
puts response.read_body
