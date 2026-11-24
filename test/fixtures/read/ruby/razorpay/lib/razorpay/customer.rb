# From razorpay/razorpay-ruby at 807e80eb25572823ebb1872529747fb9af97282e, MIT License (LICENSE.txt).
# lib/razorpay/customer.rb lines 1-17, as written; the two closing ends are added.
require 'razorpay/request'
require 'razorpay/entity'

module Razorpay
  # Customer API allows you to create and fetch customers on Razorpay
  class Customer < Entity
    def self.request
      Razorpay::Request.new('customers')
    end

    def self.create(options)
      request.create options
    end

    def self.fetch(id)
      request.fetch id
    end
  end
end
