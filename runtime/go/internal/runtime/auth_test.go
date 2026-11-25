package runtime

import (
	"errors"
	"net/http"
	"testing"
)

func withSchemes(t *testing.T, schemes map[string]authScheme) {
	t.Helper()
	saved := authSchemes
	authSchemes = schemes
	t.Cleanup(func() { authSchemes = saved })
}

func newGet(t *testing.T) *http.Request {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, "http://127.0.0.1/v1/things?a=1", nil)
	if err != nil {
		t.Fatal(err)
	}
	return req
}

func TestApplyAuthPlacements(t *testing.T) {
	withSchemes(t, map[string]authScheme{
		"bearer": {kind: "bearer", in: "header", name: "Authorization"},
		"basic":  {kind: "basic", in: "header", name: "Authorization"},
		"header": {kind: "apiKey", in: "header", name: "X-Api-Key"},
		"query":  {kind: "apiKey", in: "query", name: "api_key"},
		"cookie": {kind: "apiKey", in: "cookie", name: "session"},
	})
	cases := []struct {
		scheme string
		value  string
		check  func(*http.Request) string
		want   string
	}{
		{"bearer", "tok", func(r *http.Request) string { return r.Header.Get("Authorization") }, "Bearer tok"},
		{"bearer", "Token tok", func(r *http.Request) string { return r.Header.Get("Authorization") }, "Token tok"},
		{"basic", "user:pass", func(r *http.Request) string { return r.Header.Get("Authorization") }, "Basic dXNlcjpwYXNz"},
		{"basic", "user", func(r *http.Request) string { return r.Header.Get("Authorization") }, "Basic dXNlcjo="},
		{"header", "k1", func(r *http.Request) string { return r.Header.Get("X-Api-Key") }, "k1"},
		{"query", "k2", func(r *http.Request) string { return r.URL.RawQuery }, "a=1&api_key=k2"},
		{"cookie", "k3", func(r *http.Request) string { return r.Header.Get("Cookie") }, "session=k3"},
	}
	for _, tc := range cases {
		req := newGet(t)
		if err := applyAuth(&config{apiKey: tc.value}, req, [][]string{{tc.scheme}}); err != nil {
			t.Fatalf("%s: %v", tc.scheme, err)
		}
		if got := tc.check(req); got != tc.want {
			t.Errorf("%s %q: got %q, want %q", tc.scheme, tc.value, got, tc.want)
		}
	}
}

func TestApplyAuthAlternatives(t *testing.T) {
	withSchemes(t, map[string]authScheme{
		"bearer": {kind: "bearer", in: "header", name: "Authorization"},
		"app":    {kind: "apiKey", in: "header", name: "X-App"},
		"user":   {kind: "apiKey", in: "header", name: "X-User"},
	})
	// An AND of two schemes needs both named credentials; the api key fills
	// only a single-scheme alternative.
	req := newGet(t)
	err := applyAuth(&config{apiKey: "k", credentials: map[string]string{"app": "a"}}, req, [][]string{{"app", "user"}, {"bearer"}})
	if err != nil || req.Header.Get("X-App") != "" || req.Header.Get("Authorization") != "Bearer k" {
		t.Fatalf("fell through to bearer: err %v, X-App %q, Authorization %q", err, req.Header.Get("X-App"), req.Header.Get("Authorization"))
	}
	req = newGet(t)
	if err := applyAuth(&config{}, req, [][]string{{"bearer"}, {}}); err != nil {
		t.Fatalf("anonymous alternative refused: %v", err)
	}
	if err := applyAuth(&config{}, newGet(t), [][]string{{"bearer"}}); !errors.Is(err, ErrMissingCredential) {
		t.Fatalf("missing credential: got %v", err)
	}
	if err := applyAuth(&config{apiKey: "k"}, newGet(t), [][]string{{"unknown"}}); !errors.Is(err, ErrMissingCredential) {
		t.Fatalf("unknown scheme: got %v", err)
	}
	req = newGet(t)
	req.Header.Set("Authorization", "Bearer caller")
	if err := applyAuth(&config{apiKey: "k"}, req, [][]string{{"bearer"}}); err != nil || req.Header.Get("Authorization") != "Bearer caller" {
		t.Fatalf("a credential the caller set was replaced: %v %q", err, req.Header.Get("Authorization"))
	}
}

func TestDefaultAuthReadsTheConstants(t *testing.T) {
	if len(defaultAuth) != 1 || len(defaultAuth[0]) != 1 || defaultAuth[0][0] != DefaultAuthScheme {
		t.Fatalf("defaultAuth = %v, want [[%s]]", defaultAuth, DefaultAuthScheme)
	}
	if _, ok := authSchemes[DefaultAuthScheme]; !ok {
		t.Fatalf("the default scheme %q is not in the scheme table", DefaultAuthScheme)
	}
}
