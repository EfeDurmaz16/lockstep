require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/customers?limit=10&starting_after=cus_1")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Get.new(url)
request["Accept"] = 'application/json'
request["Authorization"] = 'Bearer sk_test_123'

response = http.request(request)
puts response.read_body
