// Excerpt of resend/resend-go at f5f95e4813a8f7afda12fb1d4295c86259f2b631, MIT license.
// resend.go lines 1-13, 35, 37, 43, 52, 72, the struct close, 82, 87-93, 125, 127, 133, 137-138 and 169-190 plus 204-205.
package resend

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type Client struct {
	client *http.Client
	BaseURL *url.URL
	Emails       *EmailsSvcImpl
	Inboxes           *InboxesSvcImpl
}

func NewCustomClient(httpClient *http.Client, apiKey string) *Client {
	baseURL, _ := url.Parse(defaultBaseURL)

	c := &Client{client: httpClient, BaseURL: baseURL, UserAgent: userAgent}

	emailsSvc := &EmailsSvcImpl{client: c}
	emailsSvc.Receiving = &ReceivingSvcImpl{client: c}
	c.Emails = emailsSvc
	inboxesSvc := &InboxesSvcImpl{client: c}
	inboxesSvc.Labels = &InboxLabelsSvcImpl{client: c}
	c.Inboxes = inboxesSvc
	return c
}

func (c *Client) NewRequest(ctx context.Context, method, path string, params any) (*http.Request, error) {
	u, err := c.BaseURL.Parse(path)
	if err != nil {
		return nil, err
	}

	// Passing the *bytes.Buffer itself (not a wrapping io.Reader) lets
	// net/http set ContentLength and GetBody, so 307/308 redirects can
	// resend the request body.
	var body io.Reader
	if params != nil {
		buf := new(bytes.Buffer)
		if err := json.NewEncoder(buf).Encode(params); err != nil {
			return nil, err
		}
		body = buf
	}

	req, err := http.NewRequestWithContext(ctx, method, u.String(), body)
	if err != nil {
		return nil, err
	}
	return req, nil
}
