require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/health?verbose=1")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Head.new(url)

response = http.request(request)
puts response.read_body
