# From lob/lob-ruby at 75ea680fb38896ab36075d975dc344c9b2365d4b, MIT License (LICENSE).
# lib/lob/api/addresses_api.rb lines 13-21, 105 and 117-158 without their comment lines; the two closing ends are added.
require 'cgi'

module Lob
  class AddressesApi
    attr_accessor :api_client

    def initialize(api_client = ApiClient.default)
      @api_client = api_client
    end

    def address_delete_with_http_info(adr_id, opts = {})

      local_var_path = '/addresses/{adr_id}'.sub('{' + 'adr_id' + '}', CGI.escape(adr_id.to_s))

      query_params = opts[:query_params] || {}

      header_params = opts[:header_params] || {}
      header_params['Accept'] = @api_client.select_header_accept(['application/json'])

      form_params = opts[:form_params] || {}

      post_body = opts[:debug_body]

      return_type = opts[:debug_return_type] || 'AddressDeletion'

      auth_names = opts[:debug_auth_names] || ['basicAuth']

      new_options = opts.merge(
        :operation => :"AddressesApi.address_delete",
        :header_params => header_params,
        :query_params => query_params,
        :form_params => form_params,
        :body => post_body,
        :auth_names => auth_names,
        :return_type => return_type
      )

      data, status_code, headers = @api_client.call_api(:DELETE, local_var_path, new_options)
      if @api_client.config.debugging
        @api_client.config.logger.debug "API called: AddressesApi#address_delete\nData: #{data.inspect}\nStatus code: #{status_code}\nHeaders: #{headers}"
      end
      return data, status_code, headers
    end

  end
end
