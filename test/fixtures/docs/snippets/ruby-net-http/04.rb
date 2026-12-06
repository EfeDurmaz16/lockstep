require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/customers/cus_123")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Get.new(url)
request["X-Request-Id"] = 'req-42'

response = http.request(request)
puts response.read_body
