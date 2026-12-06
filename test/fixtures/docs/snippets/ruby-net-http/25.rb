require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/documents/doc_1")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Patch.new(url)
request["Authorization"] = 'Bearer sk_test_123'
request["If-Match"] = '"etag-1"'
request["Content-Type"] = 'application/json'
request.body = "{\"title\":\"New\"}"

response = http.request(request)
puts response.read_body
