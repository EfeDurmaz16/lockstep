require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/search?q=Z%C3%BCrich&lang=de")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Get.new(url)
request["Accept"] = 'application/json'

response = http.request(request)
puts response.read_body
