# From resend/resend-ruby at ad29b7485dc58da1720a1a04c501eaaad0685dcc, MIT License (resend.gemspec).
# lib/resend/emails.rb lines 1-26, as written; the three closing ends are added.
# frozen_string_literal: true

module Resend
  # Module responsible for wrapping email sending API
  module Emails
    class << self
      # Sends or schedules an email.
      # see more: https://resend.com/docs/api-reference/emails/send-email
      def send(params, options: {})
        path = "emails"
        Resend::Request.new(path, params, "post", options: options).perform
      end

      # Retrieve a single email.
      # see more: https://resend.com/docs/api-reference/emails/retrieve-email
      def get(email_id = "")
        path = "emails/#{email_id}"
        Resend::Request.new(path, {}, "get").perform
      end

      # Update a scheduled email.
      # see more: https://resend.com/docs/api-reference/emails/update-email
      def update(params)
        path = "emails/#{params[:email_id]}"
        Resend::Request.new(path, params, "patch").perform
      end
    end
  end
end
