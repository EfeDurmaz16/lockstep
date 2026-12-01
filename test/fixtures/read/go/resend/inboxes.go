// Excerpt of resend/resend-go at f5f95e4813a8f7afda12fb1d4295c86259f2b631, MIT license.
// inboxes.go lines 1-8 and 129-143.
package resend

import (
	"context"
	"errors"
	"net/http"
	"net/url"
)

type InboxesSvcImpl struct {
	client  *Client
	Agent   InboxAgentSvc
	Labels  InboxLabelsSvc
	Threads *InboxThreadsSvcImpl
	Drafts  InboxDraftsSvc
}

func inboxPath(inboxId string, segments ...string) string {
	path := "inboxes/" + url.PathEscape(inboxId)
	for _, segment := range segments {
		path += "/" + url.PathEscape(segment)
	}
	return path
}
