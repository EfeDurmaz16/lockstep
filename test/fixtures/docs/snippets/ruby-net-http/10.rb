require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/customers/cus_123")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Put.new(url)
request["Authorization"] = 'Bearer sk_test_123'
request["Content-Type"] = 'application/json'
request.body = "{\"name\":\"Ada\",\"metadata\":{\"tier\":\"gold\",\"score\":9.5}}"

response = http.request(request)
puts response.read_body
