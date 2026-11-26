// Synthetic. "/v1/go/comment" must not be indexed.
package client

import (
	"fmt"
	"net/http"
)

import "encoding/json"

func (c *Client) Get(id string) (*http.Request, error) {
	_ = json.Marshal
	return http.NewRequest("GET", fmt.Sprintf("/v2/inboxes/%s/drafts", id), nil)
}

func (c *Client) Raw() string {
	return `/v2/raw/strings`
}
