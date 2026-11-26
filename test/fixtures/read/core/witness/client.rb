# Synthetic. "/v1/ruby/comment" must not be indexed.
require "ledger/resources/charge"
require_relative "ledger/util"

module Ledger
  class Charges
    def get(id)
      request(:get, "/v1/charges/#{id}")
    end

    def help
      <<~TEXT
        "/v1/heredoc/body" is prose.
      TEXT
    end

    def list
      request(:get, '/v1/charges')
    end
  end
end
