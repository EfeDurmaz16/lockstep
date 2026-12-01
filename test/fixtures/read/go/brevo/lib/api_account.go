// Excerpt of getbrevo/brevo-go at 26055debcb4cd113dd0f6ec797fff21ab8ab79a3, MIT license.
// lib/api_account.go lines 11-19, 26 and 34-48, 93 plus a closing return (the rest of the body is cut).
package lib

import (
	"context"
	"io/ioutil"
	"net/http"
	"net/url"
	"strings"
)

type AccountApiService service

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
	r, err := a.client.prepareRequest(ctx, localVarPath, localVarHttpMethod, localVarPostBody, localVarHeaderParams, localVarQueryParams, localVarFormParams, localVarFileName, localVarFileBytes)
	return localVarReturnValue, nil, err
}
