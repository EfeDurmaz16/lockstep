require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/invoices?status=open&limit=5")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Get.new(url)
request["Accept"] = 'application/json'
request["User-Agent"] = 'docs-example/1.0'

response = http.request(request)
puts response.read_body
