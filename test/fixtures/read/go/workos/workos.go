// Excerpt of workos/workos-go at fad4f4ec5a0531e4702ee1ae737bb2abe509a438, MIT license.
// options.go line 12 (as a const), workos.go lines 8-12 and 45-51 with the struct and function closes.
package workos

import "net/http"

const defaultBaseURL = "https://api.workos.com"

type Client struct {
	apiKey     string
	clientID   string
	baseURL    string
	httpClient *http.Client
}

func NewClient(apiKey string) *Client {
	c := &Client{
		apiKey:     apiKey,
		baseURL:    defaultBaseURL,
		httpClient: &http.Client{},
	}
	return c
}
