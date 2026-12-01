// Snippet of MercuryTechnologies/mercury-go client.go at 5cfe79b07b76a49607bfa3d911cfd4245a8e8c62 (Apache-2.0):
// lines 3-14, 19-21, 47, 62, 89-93, 109, 127-129 and 151-161. The client holds one service here.

package mercury

import (
	"context"
	"net/http"
	"slices"

	"github.com/MercuryTechnologies/mercury-go/internal/requestconfig"
	"github.com/MercuryTechnologies/mercury-go/option"
)

type Client struct {
	options []option.RequestOption
	Accounts AccountService
}

func NewClient(opts ...option.RequestOption) (r Client) {
	r = Client{options: opts}

	r.Accounts = NewAccountService(opts...)

	return
}

func (r *Client) Execute(ctx context.Context, method string, path string, params any, res any, opts ...option.RequestOption) error {
	opts = slices.Concat(r.options, opts)
	return requestconfig.ExecuteNewRequest(ctx, method, path, params, res, opts...)
}

func (r *Client) Get(ctx context.Context, path string, params any, res any, opts ...option.RequestOption) error {
	return r.Execute(ctx, http.MethodGet, path, params, res, opts...)
}
