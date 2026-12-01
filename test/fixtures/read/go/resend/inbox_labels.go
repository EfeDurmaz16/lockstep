// Excerpt of resend/resend-go at f5f95e4813a8f7afda12fb1d4295c86259f2b631, MIT license.
// inbox_labels.go lines 1-7, 71-73 and 83-99.
package resend

import (
	"context"
	"errors"
	"net/http"
)

type InboxLabelsSvcImpl struct {
	client *Client
}

func (s *InboxLabelsSvcImpl) ListWithContext(ctx context.Context, inboxId string) (ListInboxLabelsResponse, error) {
	if inboxId == "" {
		return ListInboxLabelsResponse{}, errors.New("[ERROR]: Inbox ID is required")
	}

	req, err := s.client.NewRequest(ctx, http.MethodGet, inboxPath(inboxId, "labels"), nil)
	if err != nil {
		return ListInboxLabelsResponse{}, ErrFailedToCreateInboxesLabelsListRequest
	}

	resp := new(ListInboxLabelsResponse)
	_, err = s.client.Perform(req, resp)
	if err != nil {
		return ListInboxLabelsResponse{}, err
	}
	return *resp, nil
}
