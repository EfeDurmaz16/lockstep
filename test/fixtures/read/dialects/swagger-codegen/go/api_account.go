// Source: https://github.com/getbrevo/brevo-go at 26055debcb4cd113dd0f6ec797fff21ab8ab79a3, lib/api_account.go
// Lines 34-50, 138 copied verbatim. License: MIT.
func (a *AccountApiService) GetAccount(ctx context.Context) (GetAccount, *http.Response, error) {
	var (
		localVarHttpMethod  = strings.ToUpper("Get")
		localVarPostBody    interface{}
		localVarFileName    string
		localVarFileBytes   []byte
		localVarReturnValue GetAccount
	)

	// create path and map variables
	localVarPath := a.client.cfg.BasePath + "/account"

	localVarHeaderParams := make(map[string]string)
	localVarQueryParams := url.Values{}
	localVarFormParams := url.Values{}

	// to determine the Content-Type header
}
