require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/customers/cus_9")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Put.new(url)
request["Idempotency-Key"] = 'idem-123'
request["Authorization"] = 'Bearer sk_test_123'
request["Content-Type"] = 'application/json'
request.body = "{\"name\":\"Grace\"}"

response = http.request(request)
puts response.read_body
