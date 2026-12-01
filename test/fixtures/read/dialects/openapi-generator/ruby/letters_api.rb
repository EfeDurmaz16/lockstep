# Source: https://github.com/lob/lob-ruby at 75ea680fb38896ab36075d975dc344c9b2365d4b, lib/lob/api/letters_api.rb
# Lines 15-16, 37-88 copied verbatim; the closing lines are added. License: MIT.
module Lob
  class LettersApi
    def letter_cancel_with_http_info(ltr_id, opts = {})
      if @api_client.config.debugging
        @api_client.config.logger.debug 'Calling API: LettersApi.letter_cancel ...'
      end
      # verify the required parameter 'ltr_id' is set
      if @api_client.config.client_side_validation && ltr_id.nil?
        fail ArgumentError, "Missing the required parameter 'ltr_id' when calling LettersApi.letter_cancel"
      end
      pattern = Regexp.new(/^ltr_[a-zA-Z0-9]+$/)
      if @api_client.config.client_side_validation && ltr_id !~ pattern
        fail ArgumentError, "invalid value for 'ltr_id' when calling LettersApi.letter_cancel, must conform to the pattern #{pattern}."
      end

      # resource path
      local_var_path = '/letters/{ltr_id}'.sub('{' + 'ltr_id' + '}', CGI.escape(ltr_id.to_s))

      # query parameters
      query_params = opts[:query_params] || {}

      # header parameters
      header_params = opts[:header_params] || {}
      # HTTP header 'Accept' (if needed)
      header_params['Accept'] = @api_client.select_header_accept(['application/json'])

      # form parameters
      form_params = opts[:form_params] || {}

      # http body (model)
      post_body = opts[:debug_body]

      # return_type
      return_type = opts[:debug_return_type] || 'LetterDeletion'

      # auth_names
      auth_names = opts[:debug_auth_names] || ['basicAuth']

      new_options = opts.merge(
        :operation => :"LettersApi.letter_cancel",
        :header_params => header_params,
        :query_params => query_params,
        :form_params => form_params,
        :body => post_body,
        :auth_names => auth_names,
        :return_type => return_type
      )

      data, status_code, headers = @api_client.call_api(:DELETE, local_var_path, new_options)
      if @api_client.config.debugging
        @api_client.config.logger.debug "API called: LettersApi#letter_cancel\nData: #{data.inspect}\nStatus code: #{status_code}\nHeaders: #{headers}"
      end
      return data, status_code, headers
    end
  end
end
