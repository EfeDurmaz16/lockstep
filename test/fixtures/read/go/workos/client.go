// Excerpt of workos/workos-go at fad4f4ec5a0531e4702ee1ae737bb2abe509a438, MIT license.
// client.go lines 3-16 and 34-103, the retry loop, the body, the headers and the response cut, a closing
// return added.
package workos

import (
	"context"
	"net/http"
	"net/url"
	"strings"
)

// request executes an HTTP request with retry logic.
func (c *Client) request(
	ctx context.Context,
	method string,
	path string,
	queryParams interface{},
	body interface{},
	result interface{},
	opts []RequestOption,
) (*http.Response, error) {
	cfg := &requestConfig{}
	for _, opt := range opts {
		opt(cfg)
	}

	baseURL := c.baseURL
	if cfg.baseURL != "" {
		baseURL = cfg.baseURL
	}
	requestURL := strings.TrimRight(baseURL, "/") + path
	if queryParams != nil {
		parsedURL, err := url.Parse(requestURL)
		if err != nil {
			return nil, err
		}
		queryValues := parsedURL.Query()
		parsedURL.RawQuery = queryValues.Encode()
		requestURL = parsedURL.String()
	}
	req, err := http.NewRequestWithContext(ctx, method, requestURL, nil)
	if err != nil {
		return nil, err
	}
	return c.httpClient.Do(req)
}
