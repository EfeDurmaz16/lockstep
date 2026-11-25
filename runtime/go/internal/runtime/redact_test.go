package runtime

import (
	"context"
	"errors"
	"net/url"
	"strings"
	"testing"
)

func TestTransportErrorDropsTheURL(t *testing.T) {
	cause := errors.New("connection refused")
	err := transportError(&request{method: "GET", route: "/v1/things/{id}"}, context.Background(),
		&url.Error{Op: "Get", URL: "http://h/v1/things/secret-id?api_key=secret", Err: cause})
	if strings.Contains(err.Error(), "secret") || !errors.Is(err, cause) {
		t.Fatalf("transportError = %v", err)
	}
	ctx, cancel := context.WithCancelCause(context.Background())
	cancel(context.DeadlineExceeded)
	err = transportError(&request{method: "GET", route: "/r"}, ctx, context.Canceled)
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("a header timeout must read as a deadline: %v", err)
	}
}
