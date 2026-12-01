// Synthetic fixture (no third-party code).
package resendlike

import (
	"context"
	"net/http"
)

type SegmentsSvc struct{ client *Client }

func (s *SegmentsSvc) Create(ctx context.Context, params interface{}) error {
	_, err := s.client.NewRequest(ctx, http.MethodPost, "segments", params)
	return err
}

func (s *SegmentsSvc) List(ctx context.Context) error {
	_, err := s.client.NewRequest(ctx, http.MethodGet, "segments", nil)
	return err
}

func (s *SegmentsSvc) Get(ctx context.Context, id string) error {
	_, err := s.client.NewRequest(ctx, http.MethodGet, "segments/"+id, nil)
	return err
}

func (s *SegmentsSvc) Remove(ctx context.Context, id string) error {
	_, err := s.client.NewRequest(ctx, http.MethodDelete, "segments/"+id, nil)
	return err
}
