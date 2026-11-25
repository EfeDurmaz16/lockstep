package runtime

import (
	"net/http"
	"testing"
	"time"
)

func TestBackoffStaysInItsJitterBand(t *testing.T) {
	for attempt, base := range []time.Duration{time.Second, 2 * time.Second, 4 * time.Second, 8 * time.Second, 8 * time.Second} {
		for range 50 {
			got := backoff(attempt)
			if got > base || got < base-base/5 {
				t.Fatalf("backoff(%d) = %v, want within [%v, %v]", attempt, got, base-base/5, base)
			}
		}
	}
}

func TestRetryAfterForms(t *testing.T) {
	cases := []struct {
		name   string
		header http.Header
		want   time.Duration
	}{
		{"milliseconds win", http.Header{"Retry-After-Ms": {"250"}, "Retry-After": {"9"}}, 250 * time.Millisecond},
		{"seconds", http.Header{"Retry-After": {"2"}}, 2 * time.Second},
		{"fractional seconds", http.Header{"Retry-After": {"0.5"}}, 500 * time.Millisecond},
		{"bad milliseconds fall back to seconds", http.Header{"Retry-After-Ms": {"soon"}, "Retry-After": {"3"}}, 3 * time.Second},
		{"past date", http.Header{"Retry-After": {"Mon, 02 Jan 2006 15:04:05 GMT"}}, 0},
		{"junk", http.Header{"Retry-After": {"later"}}, 0},
		{"negative", http.Header{"Retry-After": {"-1"}}, 0},
		{"absent", http.Header{}, 0},
	}
	for _, tc := range cases {
		if got := retryAfter(tc.header); got != tc.want {
			t.Errorf("%s: retryAfter = %v, want %v", tc.name, got, tc.want)
		}
	}
	future := time.Now().Add(30 * time.Second).UTC().Format(http.TimeFormat)
	if got := retryAfter(http.Header{"Retry-After": {future}}); got <= 25*time.Second || got > 30*time.Second {
		t.Errorf("future date: retryAfter = %v, want about 30s", got)
	}
}

func TestRetryDelayCapsTheServerAsk(t *testing.T) {
	if got := retryDelay(&APIError{RetryAfter: 10 * time.Minute}, 0); got != maxRetryAfter {
		t.Fatalf("retryDelay = %v, want the cap %v", got, maxRetryAfter)
	}
	if got := retryDelay(&APIError{RetryAfter: 3 * time.Second}, 0); got != 3*time.Second {
		t.Fatalf("retryDelay = %v, want 3s", got)
	}
	if got := retryDelay(&APIError{}, 1); got > 2*time.Second || got < 1600*time.Millisecond {
		t.Fatalf("retryDelay without an ask = %v, want the backoff of attempt 1", got)
	}
}

func TestRetryableStatusAndVeto(t *testing.T) {
	for status, want := range map[int]bool{400: false, 401: false, 404: false, 408: true, 409: true, 422: false, 429: true, 500: true, 503: true, 599: true} {
		if got := retryableStatus(status); got != want {
			t.Errorf("retryableStatus(%d) = %v, want %v", status, got, want)
		}
	}
	vetoed := &http.Response{StatusCode: 503, Header: http.Header{"X-Should-Retry": {"FALSE"}}}
	if shouldRetryResponse(vetoed) {
		t.Error("X-Should-Retry: false must stop a retry")
	}
}

func TestRetryLimitSendsAnUnkeyedWriteOnce(t *testing.T) {
	cfg := &config{maxRetries: -1}
	write := &request{method: http.MethodPost}
	if got := retryLimit(cfg, write, true, ""); got != 0 {
		t.Errorf("unkeyed write: %d retries, want 0", got)
	}
	if got := retryLimit(cfg, write, true, "k"); got != defaultMaxRetries {
		t.Errorf("keyed write: %d retries, want %d", got, defaultMaxRetries)
	}
	if got := retryLimit(cfg, &request{method: http.MethodPut, idempotent: true}, true, ""); got != defaultMaxRetries {
		t.Errorf("idempotent write: %d retries, want %d", got, defaultMaxRetries)
	}
	if got := retryLimit(&config{maxRetries: 5}, &request{method: http.MethodGet}, false, ""); got != 5 {
		t.Errorf("read with WithMaxRetries(5): %d retries, want 5", got)
	}
	if isUnsafe(http.MethodGet) || isUnsafe("QUERY") || !isUnsafe(http.MethodDelete) {
		t.Error("only GET and QUERY are safe")
	}
}

func TestIdempotencyKeyOrder(t *testing.T) {
	header := http.Header{idempotencyHeader: {"from-header"}}
	if got := idempotencyKeyFor(&config{idempotencyKey: "per-call"}, &request{}, header); got != "per-call" || header.Get(idempotencyHeader) != "per-call" {
		t.Fatalf("per-call key: got %q, header %q", got, header.Get(idempotencyHeader))
	}
	header = http.Header{idempotencyHeader: {"from-header"}}
	if got := idempotencyKeyFor(&config{}, &request{mintKey: true}, header); got != "from-header" {
		t.Fatalf("header key: got %q", got)
	}
	header = http.Header{}
	if got := idempotencyKeyFor(&config{}, &request{}, header); got != "" || header.Get(idempotencyHeader) != "" {
		t.Fatalf("no key and no mint: got %q", got)
	}
	minted := idempotencyKeyFor(&config{}, &request{mintKey: true}, http.Header{})
	if len(minted) != len("go-")+32 || minted[:3] != "go-" {
		t.Fatalf("minted key %q, want go- and 32 hex digits", minted)
	}
}
