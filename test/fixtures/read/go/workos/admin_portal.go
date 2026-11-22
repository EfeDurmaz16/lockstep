// Excerpt of workos/workos-go at fad4f4ec5a0531e4702ee1ae737bb2abe509a438, MIT license.
// admin_portal.go lines 3-12 and 39-62 (the parameter structs are cut), plus a written Evict method that
// holds the map delete of jwks_cache.go line 126.
package workos

import (
	"context"
)

type AdminPortalService struct {
	client *Client
}

func (s *AdminPortalService) GenerateLink(ctx context.Context, params *AdminPortalGenerateLinkParams, opts ...RequestOption) (*PortalLinkResponse, error) {
	var result PortalLinkResponse
	_, err := s.client.request(ctx, "POST", "/portal/generate_link", nil, params, &result, opts)
	if err != nil {
		return nil, err
	}
	return &result, nil
}

func (s *AdminPortalService) RevokeLink(ctx context.Context, params *AdminPortalRevokeLinkParams, opts ...RequestOption) error {
	_, err := s.client.request(ctx, "POST", "/portal/revoke_link", nil, params, nil, opts)
	return err
}

// Go's predeclared delete, not DELETE.
func (s *AdminPortalService) Evict(entries map[string]string, oldestURL string) {
	delete(entries, oldestURL)
}
