# From razorpay/razorpay-ruby at 807e80eb25572823ebb1872529747fb9af97282e, MIT License (LICENSE.txt).
# lib/razorpay/request.rb lines 1, 4-10, 14-16, 38-42, 51-53 and 71-85, as written; the two closing ends are added.
require 'httparty'

module Razorpay
  # Request objects are used to create fetch
  # objects, which make requests to the server
  # using HTTParty
  class Request
    include HTTParty
    def initialize(entity_name = nil, host = Razorpay::API_HOST)
      self.class.base_uri(get_base_url(host))
      @entity_name = entity_name
    end

    def fetch(id, version="v1")
      request :get, "/#{version}/#{@entity_name}/#{id}"
    end

    def get(url, data = {}, version="v1")
      request :get, "/#{version}/#{@entity_name}/#{url}", data
    end

    def request(method, url, data = {})
      create_instance raw_request(method, url, data)
    end

    def raw_request(method, url, data = {}) 
      case method
      when :get
        @options[:query] = data
      when :post, :put, :patch
        @options[:body] = data
      end
      
      self.class.send(method, url, @options)
    end

  end
end
