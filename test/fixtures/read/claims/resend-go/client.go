// Synthetic fixture (no third-party code): a resend-go-like client. NewRequest is the transport.
package resendlike

import (
	"context"
	"net/http"
)

type Client struct {
	baseURL string
	http    *http.Client
	Emails  *EmailsSvc
}

func (c *Client) NewRequest(ctx context.Context, method, path string, body interface{}) (*http.Request, error) {
	return http.NewRequestWithContext(ctx, method, c.baseURL+"/"+path, nil)
}
