require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/me")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Get.new(url)
request["Authorization"] = 'Bearer sk_test_123'
request["Accept"] = 'application/json'
request["Accept-Language"] = 'en-US'
request["X-Api-Version"] = '2024-01-01'
request["Cache-Control"] = 'no-cache'

response = http.request(request)
puts response.read_body
