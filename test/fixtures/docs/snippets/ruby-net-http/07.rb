require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/notes")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Post.new(url)
request["Content-Type"] = 'application/json'
request.body = "{\"text\":\"She said \\\"hi\\\"\\nthen left\\ttab\",\"path\":\"C:\\\\Users\\\\ada\"}"

response = http.request(request)
puts response.read_body
