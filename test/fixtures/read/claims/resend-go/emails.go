// Synthetic fixture (no third-party code). Attachments are sent through exchange(), a helper no
// reader follows, so GET /emails/{id}/attachments is read nowhere; its path literal is the witness.
package resendlike

import (
	"context"
	"fmt"
	"net/http"
)

const attachmentsRoute = "emails/%s/attachments"

type EmailsSvc struct{ client *Client }

func (s *EmailsSvc) Send(ctx context.Context, params interface{}) error {
	_, err := s.client.NewRequest(ctx, http.MethodPost, "emails", params)
	return err
}

func (s *EmailsSvc) Get(ctx context.Context, id string) error {
	_, err := s.client.NewRequest(ctx, http.MethodGet, "emails/"+id, nil)
	return err
}

func (s *EmailsSvc) Update(ctx context.Context, id string, params interface{}) error {
	_, err := s.client.NewRequest(ctx, http.MethodPatch, "emails/"+id, params)
	return err
}

func (s *EmailsSvc) Cancel(ctx context.Context, id string) error {
	_, err := s.client.NewRequest(ctx, http.MethodPost, "emails/"+id+"/cancel", nil)
	return err
}

func (s *EmailsSvc) ListAttachments(ctx context.Context, id string) error {
	return s.client.exchange(ctx, fmt.Sprintf(attachmentsRoute, id))
}
