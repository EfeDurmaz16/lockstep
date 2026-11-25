package runtime

import (
	"bytes"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestNewAPIErrorReadsTheBodyAndHeaders(t *testing.T) {
	res := &http.Response{StatusCode: 429, Header: http.Header{"Request-Id": {"req_9"}, "Retry-After": {"2"}}}
	body := []byte(`{"error":{"code":"rate_limited","message":"slow down","param":"limit","doc_url":"https://docs.example/rl"}}`)
	e := newAPIError(&request{method: "GET", route: "/v1/customers/{id}"}, res, body)
	if e.Code != "rate_limited" || e.Message != "slow down" || e.Param != "limit" || e.DocURL != "https://docs.example/rl" {
		t.Fatalf("body fields: %+v", e)
	}
	if e.RequestID != "req_9" || e.RetryAfter != 2*time.Second {
		t.Fatalf("header fields: %q %v", e.RequestID, e.RetryAfter)
	}
	if !IsRateLimited(e) || IsNotFound(e) || !e.Retryable() || IsServerError(e) {
		t.Fatal("predicates")
	}
	wrapped := fmt.Errorf("outer: %w", e)
	if !IsStatus(wrapped, 429) {
		t.Fatal("IsStatus does not see through a wrap")
	}
	outer := newAPIError(&request{}, res, []byte(`{"code":"outer","error":{"code":"inner","message":"m"}}`))
	if outer.Code != "outer" || outer.Message != "m" {
		t.Fatalf("outer members win, nested fill the rest: %+v", outer)
	}
}

func TestAPIErrorIsSafeToLog(t *testing.T) {
	e := newAPIError(&request{method: "GET", route: "/v1/customers/{id}"},
		&http.Response{StatusCode: 404, Header: http.Header{"X-Request-Id": {"r1"}}},
		[]byte(`{"code":"missing","message":"secret-value"}`))
	text := e.Error()
	if text != Slug+": GET /v1/customers/{id}: 404 Not Found (code missing) request r1" {
		t.Fatalf("Error() = %q", text)
	}
	var buf bytes.Buffer
	slog.New(slog.NewTextHandler(&buf, nil)).Info("failed", "err", e)
	if strings.Contains(buf.String(), "secret-value") || !strings.Contains(buf.String(), "status=404") {
		t.Fatalf("log line: %s", buf.String())
	}
	var out struct{ Message string }
	if err := e.DecodeBody(&out); err != nil || out.Message != "secret-value" {
		t.Fatalf("DecodeBody: %v %+v", err, out)
	}
}

func TestDecodeErrorUnwraps(t *testing.T) {
	cause := errors.New("bad json")
	err := error(&DecodeError{Method: "GET", Route: "/x", StatusCode: 200, Err: cause})
	if !errors.Is(err, cause) || !strings.HasPrefix(err.Error(), Slug+": GET /x: 200") {
		t.Fatalf("DecodeError: %v", err)
	}
}
