# From resend/resend-ruby at ad29b7485dc58da1720a1a04c501eaaad0685dcc, MIT License (resend.gemspec).
# lib/resend/request.rb lines 1-11, 16-19 and 31-41, as written; the end of initialize and the two closing ends are added.
# frozen_string_literal: true

module Resend
  # This class is responsible for making the appropriate HTTP calls
  # and raising the specific errors based on the response.
  class Request
    BASE_URL = ENV["RESEND_BASE_URL"] || "https://api.resend.com/"

    attr_accessor :body, :verb, :options

    def initialize(path = "", body = {}, verb = "POST", options: {})
      @path = path
      @body = body
      @verb = verb
      @options = options
    end

    # Performs the HTTP call
    def perform
      options = build_request_options
      resp = HTTParty.send(@verb.to_sym, "#{BASE_URL}#{@path}", options)

      check_json!(resp)
      data = process_response(resp)
      headers = extract_headers(resp)

      Resend::Response.new(data, headers)
    end
  end
end
