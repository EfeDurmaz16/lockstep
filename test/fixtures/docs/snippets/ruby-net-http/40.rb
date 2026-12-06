require 'uri'
require 'net/http'

url = URI("https://api.example.com/v1/profiles")

http = Net::HTTP.new(url.host, url.port)
http.use_ssl = true

request = Net::HTTP::Post.new(url)
request["Authorization"] = 'Bearer sk_test_123'
request["Content-Type"] = 'application/json'
request.body = "{\"handle\":\"ada\",\"age\":36,\"admin\":false,\"score\":0.5,\"tags\":[\"math\",\"poetry\"],\"address\":{\"city\":\"London\",\"zip\":\"W1\"},\"bio\":\"\",\"spouse\":null,\"langs\":[{\"code\":\"en\"}],\"rank\":-1}"

response = http.request(request)
puts response.read_body
