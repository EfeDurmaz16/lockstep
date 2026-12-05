package runtime

import (
	"context"
	"errors"
	"net/http"
	"testing"
)

// A JSON operation whose server answers binary keeps its declared Go type:
// the call fails with a typed decode error that carries the exact bytes and
// the response's content type, so nothing is lost or decoded as text.
func TestAnUndeclaredBinaryBodyIsADecodeErrorWithTheExactBytes(t *testing.T) {
	payload := "\x89PNG\r\n\x1a\n\xff\xfe\x00\x80\xc3\x28"
	s := server(t, ScriptedResponse{Status: 200, Header: http.Header{"Content-Type": {"application/octet-stream"}, "X-Request-Id": {"req_1"}}, Body: payload})
	c := client(t, testConstants(s.URL))
	var out struct {
		ID string `json:"id"`
	}
	err := c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, &out)
	var apiErr *APIError
	if !errors.As(err, &apiErr) || !IsDecodeError(err) {
		t.Fatalf("want a decode APIError, got %v", err)
	}
	if string(apiErr.Body) != payload {
		t.Fatalf("body bytes %q, want %q", apiErr.Body, payload)
	}
	if apiErr.Header.Get("Content-Type") != "application/octet-stream" {
		t.Fatalf("content type %q", apiErr.Header.Get("Content-Type"))
	}
}
