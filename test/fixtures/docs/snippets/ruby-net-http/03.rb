require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/search?q=hello+world&filter=a%26b%3Dc")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Get.new(url)
request["Authorization"] = 'Bearer sk_test_123'

response = http.request(request)
puts response.read_body
