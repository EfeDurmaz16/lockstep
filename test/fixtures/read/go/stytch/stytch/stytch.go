// Excerpt of stytchauth/stytch-go at f9d86e20c3eb41cdddd531b3eb1de65616b98aca, MIT license.
// stytch/stytch.go lines 1-15, 28-38, 63-71, 73-89 and 91-109 (the body read, the error type and New are cut).
package stytch

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"strings"

	"github.com/stytchauth/stytch-go/v18/stytch/config"
)

type Client interface {
	NewRequest(ctx context.Context, params RequestParams) error
	RawRequest(ctx context.Context, params RequestParams) ([]byte, error)
	GetConfig() *config.Config
	GetHTTPClient() *http.Client
}

type DefaultClient struct {
	Config     *config.Config
	HTTPClient *http.Client
}

type RequestParams struct {
	Method      string
	Path        string
	QueryParams map[string]string
	Body        []byte
	V           interface{}
	Headers     map[string][]string
}

func (c *DefaultClient) GetConfig() *config.Config  { return c.Config }
func (c *DefaultClient) GetHTTPClient() *http.Client { return c.HTTPClient }

func (c *DefaultClient) NewRequest(ctx context.Context, params RequestParams) error {
	_, err := c.RawRequest(ctx, params)
	if err != nil {
		return fmt.Errorf("error decoding http request: %w", err)
	}
	return nil
}

func (c *DefaultClient) RawRequest(ctx context.Context, params RequestParams) ([]byte, error) {
	if !strings.HasPrefix(params.Path, "/") {
		params.Path = "/" + params.Path
	}
	baseURI := c.Config.BaseURI
	params.Path = string(baseURI) + params.Path

	req, err := http.NewRequestWithContext(ctx, params.Method, params.Path, bytes.NewReader(params.Body))
	if err != nil {
		return nil, fmt.Errorf("error creating http request: %w", err)
	}
	_, err = c.HTTPClient.Do(req)
	return nil, err
}
