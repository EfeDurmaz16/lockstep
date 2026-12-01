// Excerpt of getbrevo/brevo-go at 26055debcb4cd113dd0f6ec797fff21ab8ab79a3, MIT license.
// lib/client.go lines 11, 13-34, 43-45, 102, 104-106, 236-246, 303, 309, 317 and 320-324 plus closing lines (the rest of the body is cut).
package lib

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/oauth2"
)

type APIClient struct {
	cfg    *Configuration
	common service // Reuse a single struct instead of allocating one for each service on the heap.
}

type service struct {
	client *APIClient
}

func (c *APIClient) prepareRequest(
	ctx context.Context,
	path string, method string,
	postBody interface{},
	headerParams map[string]string,
	queryParams url.Values,
	formParams url.Values,
	fileName string,
	fileBytes []byte) (localVarRequest *http.Request, err error) {

	var body *bytes.Buffer
	url, err := url.Parse(path)
	query := url.Query()
	url.RawQuery = query.Encode()
	if body != nil {
		localVarRequest, err = http.NewRequest(method, url.String(), body)
	} else {
		localVarRequest, err = http.NewRequest(method, url.String(), nil)
	}
	return localVarRequest, nil
}
