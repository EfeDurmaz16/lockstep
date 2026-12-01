// Excerpt of getbrevo/brevo-go at 26055debcb4cd113dd0f6ec797fff21ab8ab79a3, MIT license.
// lib/api_contacts.go lines 11-21 and 1357-1368 plus a closing return (the rest of the body is cut).
package lib

import (
	"context"
	"fmt"
	"github.com/antihax/optional"
	"io/ioutil"
	"net/http"
	"net/url"
	"strings"
)

func (a *ContactsApiService) GetContactInfo(ctx context.Context, identifier string, localVarOptionals *GetContactInfoOpts) (GetExtendedContactDetails, *http.Response, error) {
	var (
		localVarHttpMethod  = strings.ToUpper("Get")
		localVarPostBody    interface{}
		localVarFileName    string
		localVarFileBytes   []byte
		localVarReturnValue GetExtendedContactDetails
	)

	// create path and map variables
	localVarPath := a.client.cfg.BasePath + "/contacts/{identifier}"
	localVarPath = strings.Replace(localVarPath, "{"+"identifier"+"}", fmt.Sprintf("%v", identifier), -1)
	return localVarReturnValue, nil, nil
}
