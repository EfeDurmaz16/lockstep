// Source: https://github.com/resend/resend-go at f5f95e4813a8f7afda12fb1d4295c86259f2b631, emails.go
// Lines 1, 582-602 copied verbatim. License: MIT.
package resend
func (s *EmailsSvcImpl) GetWithContext(ctx context.Context, emailId string) (*Email, error) {
	path := "emails/" + emailId

	// Prepare request
	req, err := s.client.NewRequest(ctx, http.MethodGet, path, nil)
	if err != nil {
		return nil, ErrFailedToCreateEmailsGetRequest
	}

	// Build response recipient obj
	emailResponse := new(Email)

	// Send Request
	_, err = s.client.Perform(req, emailResponse)

	if err != nil {
		return nil, err
	}

	return emailResponse, nil
}
