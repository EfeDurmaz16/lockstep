package runtime

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

// These tests run the whole transport against a loopback server on a real
// socket: no HTTP is mocked.

func serve(t *testing.T, responses ...ScriptedResponse) *ScriptServer {
	t.Helper()
	s, err := NewScriptServer(responses...)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s
}

// client returns a client for s whose backoff records the waits instead of
// sleeping.
func client(t *testing.T, s *ScriptServer, opts ...Option) (*Client, *[]time.Duration) {
	t.Helper()
	t.Setenv(EnvAPIKey, "")
	t.Setenv(EnvBaseURL, "")
	c, err := New(append([]Option{WithBaseURL(s.URL)}, opts...)...)
	if err != nil {
		t.Fatal(err)
	}
	var waits []time.Duration
	c.cfg.sleep = func(ctx context.Context, d time.Duration) error {
		waits = append(waits, d)
		return ctx.Err()
	}
	return c, &waits
}

func jsonResponse(status int, body string) ScriptedResponse {
	return ScriptedResponse{Status: status, Header: http.Header{"Content-Type": {"application/json"}}, Body: body}
}

func TestCallSendsCredentialPathQueryAndHeaders(t *testing.T) {
	s := serve(t, ScriptedResponse{Status: 200, Header: http.Header{"X-Request-Id": {"req_1"}}, Body: `{"id":"c1","name":"Ada"}`})
	c, _ := client(t, s, WithAPIKey("sk_test"), WithHeader("X-Trace", "t1"), WithQueryParam("beta", "1"))
	var out customer
	var res *http.Response
	r := &request{
		method: "GET",
		route:  "/v1/customers/{id}",
		path:   "/v1/customers/" + escapePathParam("a/b"),
		query:  url.Values{"expand": paramValues([]string{"x", "y"})},
		auth:   defaultAuth,
	}
	if err := c.call(context.Background(), r, &out, []Option{WithResponseInto(&res)}); err != nil {
		t.Fatal(err)
	}
	if out.ID != "c1" || res == nil || res.Header.Get("X-Request-Id") != "req_1" {
		t.Fatalf("out %+v, response %v", out, res)
	}
	got := s.Requests()[0]
	if got.Path != "/v1/customers/a%2Fb" {
		t.Errorf("path %q", got.Path)
	}
	if q, _ := url.ParseQuery(got.RawQuery); strings.Join(q["expand"], ",") != "x,y" || q.Get("beta") != "1" {
		t.Errorf("query %q", got.RawQuery)
	}
	if got.Header.Get("Authorization") != "Bearer sk_test" || got.Header.Get("X-Trace") != "t1" || got.Header.Get("Accept") != "application/json" {
		t.Errorf("header %v", got.Header)
	}
	if ua := got.Header.Get("User-Agent"); !strings.HasPrefix(ua, Product+"/Go "+Version+" (go") {
		t.Errorf("User-Agent %q", ua)
	}
}

func TestReadIsRetriedWithBackoffAndRetryAfter(t *testing.T) {
	s := serve(t,
		ScriptedResponse{Status: 503},
		ScriptedResponse{Status: 429, Header: http.Header{"Retry-After": {"3"}}},
		jsonResponse(200, `{"ok":true}`),
	)
	c, waits := client(t, s, WithAPIKey("k"))
	var out map[string]bool
	if err := c.Do(context.Background(), "get", "/v1/health", nil, &out); err != nil {
		t.Fatal(err)
	}
	if !out["ok"] || len(s.Requests()) != 3 {
		t.Fatalf("out %v after %d requests", out, len(s.Requests()))
	}
	if len(*waits) != 2 || (*waits)[0] > time.Second || (*waits)[1] != 3*time.Second {
		t.Fatalf("waits %v, want a backoff then the server's 3s", *waits)
	}
}

func TestUnkeyedWriteIsSentOnce(t *testing.T) {
	s := serve(t, ScriptedResponse{Status: 503, Body: `{"message":"down"}`}, jsonResponse(200, `{}`))
	c, _ := client(t, s, WithAPIKey("k"))
	err := c.Do(context.Background(), "POST", "/v1/orders", map[string]int{"qty": 1}, nil)
	var apiErr *APIError
	if !errors.As(err, &apiErr) || apiErr.StatusCode != 503 || apiErr.Message != "down" {
		t.Fatalf("err = %v", err)
	}
	got := s.Requests()
	if len(got) != 1 || got[0].Header.Get(idempotencyHeader) != "" {
		t.Fatalf("%d requests, key %q", len(got), got[0].Header.Get(idempotencyHeader))
	}
	if string(got[0].Body) != `{"qty":1}` || got[0].Header.Get("Content-Type") != "application/json" {
		t.Fatalf("body %q type %q", got[0].Body, got[0].Header.Get("Content-Type"))
	}
}

func TestKeyedWriteIsRetriedWithTheSameKey(t *testing.T) {
	s := serve(t, ScriptedResponse{Status: 500}, jsonResponse(201, `{"id":"o1"}`))
	c, _ := client(t, s, WithAPIKey("k"), WithIdempotencyKey("ignored-at-construction"))
	if err := c.Do(context.Background(), "POST", "/v1/orders", map[string]int{"qty": 1}, nil, WithIdempotencyKey("op-1")); err != nil {
		t.Fatal(err)
	}
	got := s.Requests()
	if len(got) != 2 || got[0].Header.Get(idempotencyHeader) != "op-1" || got[1].Header.Get(idempotencyHeader) != "op-1" {
		t.Fatalf("%d requests with keys %v", len(got), got)
	}
	s2 := serve(t, ScriptedResponse{Status: 500})
	c2, _ := client(t, s2, WithAPIKey("k"), WithIdempotencyKey("client-level"))
	_ = c2.Do(context.Background(), "POST", "/v1/orders", nil, nil)
	if key := s2.Requests()[0].Header.Get(idempotencyHeader); key != "" || len(s2.Requests()) != 1 {
		t.Fatalf("a client-level key reached a write: %q", key)
	}
}

func TestShouldRetryFalseStopsRetries(t *testing.T) {
	s := serve(t, ScriptedResponse{Status: 503, Header: http.Header{"X-Should-Retry": {"false"}}}, jsonResponse(200, `{}`))
	c, _ := client(t, s, WithAPIKey("k"))
	if err := c.Do(context.Background(), "GET", "/v1/health", nil, nil); !IsServerError(err) || len(s.Requests()) != 1 {
		t.Fatalf("err %v after %d requests", err, len(s.Requests()))
	}
}

func TestMissingCredentialSendsNothing(t *testing.T) {
	s := serve(t, jsonResponse(200, `{}`))
	c, _ := client(t, s)
	if err := c.Do(context.Background(), "GET", "/v1/health", nil, nil); !errors.Is(err, ErrMissingCredential) {
		t.Fatalf("err = %v", err)
	}
	if n := len(s.Requests()); n != 0 {
		t.Fatalf("%d requests were sent without a credential", n)
	}
}

func TestEnvironmentSuppliesKeyAndBaseURL(t *testing.T) {
	s := serve(t, jsonResponse(200, `{}`))
	t.Setenv(EnvAPIKey, "from-env")
	t.Setenv(EnvBaseURL, s.URL)
	c, err := New()
	if err != nil {
		t.Fatal(err)
	}
	if err := c.Do(context.Background(), "GET", "/v1/health", nil, nil); err != nil {
		t.Fatal(err)
	}
	if got := s.Requests()[0].Header.Get("Authorization"); got != "Bearer from-env" {
		t.Fatalf("Authorization %q", got)
	}
}

func TestAPIKeyFuncRunsPerAttempt(t *testing.T) {
	s := serve(t, ScriptedResponse{Status: 502}, jsonResponse(200, `{}`))
	n := 0
	c, _ := client(t, s, WithAPIKeyFunc(func(context.Context) (string, error) {
		n++
		return "tok" + string(rune('0'+n)), nil
	}))
	if err := c.Do(context.Background(), "GET", "/v1/health", nil, nil); err != nil {
		t.Fatal(err)
	}
	got := s.Requests()
	if got[0].Header.Get("Authorization") != "Bearer tok1" || got[1].Header.Get("Authorization") != "Bearer tok2" {
		t.Fatalf("credentials %q %q", got[0].Header.Get("Authorization"), got[1].Header.Get("Authorization"))
	}
	failing, _ := client(t, s, WithAPIKeyFunc(func(context.Context) (string, error) { return "", errors.New("vault down") }))
	if err := failing.Do(context.Background(), "GET", "/v1/health", nil, nil); err == nil || !strings.Contains(err.Error(), "vault down") {
		t.Fatalf("err = %v", err)
	}
	if len(s.Requests()) != 2 {
		t.Fatal("a failed credential function still sent a request")
	}
}

func TestTimeoutBoundsAnAttempt(t *testing.T) {
	s := serve(t, ScriptedResponse{Status: 200, Delay: 5 * time.Second})
	c, _ := client(t, s, WithAPIKey("k"), WithTimeout(50*time.Millisecond), WithMaxRetries(0))
	start := time.Now()
	err := c.Do(context.Background(), "GET", "/v1/health", nil, nil)
	if !errors.Is(err, context.DeadlineExceeded) || time.Since(start) > 2*time.Second {
		t.Fatalf("err %v after %v", err, time.Since(start))
	}
}

func TestConnectionErrorKeepsSecretsOut(t *testing.T) {
	s := serve(t)
	base := s.URL
	_ = s.Close()
	t.Setenv(EnvAPIKey, "")
	t.Setenv(EnvBaseURL, "")
	c, _ := New(WithBaseURL(base), WithAPIKey("k"), WithMaxRetries(1))
	var waits int
	c.cfg.sleep = func(context.Context, time.Duration) error { waits++; return nil }
	err := c.call(context.Background(), &request{method: "GET", route: "/v1/things/{id}", path: "/v1/things/secret-id", query: url.Values{"token": {"secret-q"}}, auth: defaultAuth}, nil, nil)
	if err == nil || strings.Contains(err.Error(), "secret") || waits != 1 {
		t.Fatalf("err %v after %d waits", err, waits)
	}
}

func TestPaginateWalksCursorPagesLazily(t *testing.T) {
	s := serve(t,
		jsonResponse(200, `{"data":[{"id":"1"},{"id":"2"}],"next_cursor":"c2"}`),
		jsonResponse(200, `{"data":[{"id":"3"}],"next_cursor":null}`),
	)
	c, _ := client(t, s, WithAPIKey("k"))
	first := &request{method: "GET", route: "/v1/customers", path: "/v1/customers", query: url.Values{"limit": {"2"}}, auth: defaultAuth}
	seq := paginate[customer](context.Background(), c, first, pageSpec{style: "cursor", param: "starting_after"}, nil)
	if n := len(s.Requests()); n != 0 {
		t.Fatalf("%d requests before the first item was read", n)
	}
	var ids []string
	for item, err := range seq {
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, item.ID)
	}
	got := s.Requests()
	if strings.Join(ids, ",") != "1,2,3" || len(got) != 2 {
		t.Fatalf("ids %v after %d requests", ids, len(got))
	}
	if q, _ := url.ParseQuery(got[1].RawQuery); q.Get("starting_after") != "c2" || q.Get("limit") != "2" {
		t.Fatalf("second page query %q", got[1].RawQuery)
	}
}

func TestPaginateStopsOnARepeatedPage(t *testing.T) {
	page := jsonResponse(200, `{"data":[{"id":"1"}],"next":"/v1/customers?page=1"}`)
	s := serve(t, page, page)
	c, _ := client(t, s, WithAPIKey("k"))
	first := &request{method: "GET", route: "/v1/customers", path: "/v1/customers", query: url.Values{"page": {"1"}}, auth: defaultAuth}
	var last error
	for _, err := range paginate[customer](context.Background(), c, first, pageSpec{style: "page", param: "page"}, nil) {
		last = err
	}
	if !errors.Is(last, ErrPageLoop) {
		t.Fatalf("last err = %v", last)
	}
	for _, err := range failedSeq[customer](ErrMissingPathParam) {
		if !errors.Is(err, ErrMissingPathParam) {
			t.Fatal(err)
		}
	}
}

func TestStreamOverTheSocket(t *testing.T) {
	s := serve(t, ScriptedResponse{Status: 200, Header: http.Header{"Content-Type": {"text/event-stream"}},
		Body: "event: delta\ndata: {\"delta\":\"he\"}\n\ndata: {\"delta\":\"llo\"}\n\ndata: [DONE]\n\n"})
	c, _ := client(t, s, WithAPIKey("k"), WithTimeout(time.Second))
	r := &request{method: "POST", route: "/v1/responses", path: "/v1/responses", body: map[string]bool{"stream": true}, hasBody: true,
		accept: "text/event-stream", streaming: true, auth: defaultAuth}
	res, err := c.send(context.Background(), r, nil)
	if err != nil {
		t.Fatal(err)
	}
	stream := newStream[event](r, res)
	defer stream.Close()
	var text strings.Builder
	for stream.Next() {
		text.WriteString(stream.Current().Delta)
	}
	if stream.Err() != nil || text.String() != "hello" {
		t.Fatalf("text %q err %v", text.String(), stream.Err())
	}
	if got := s.Requests()[0].Header.Get("Accept"); got != "text/event-stream" {
		t.Fatalf("Accept %q", got)
	}
}

func TestFormBodyOverTheSocket(t *testing.T) {
	s := serve(t, jsonResponse(200, `{}`))
	c, _ := client(t, s, WithAPIKey("k"))
	body := map[string]any{"amount": 5, "tags": []string{"a", "b"}}
	r := &request{method: "POST", route: "/v1/charges", path: "/v1/charges", body: body, hasBody: true,
		encode: func() ([]byte, string, error) { return encodeForm(body) }, auth: defaultAuth}
	if err := c.call(context.Background(), r, nil, nil); err != nil {
		t.Fatal(err)
	}
	got := s.Requests()[0]
	if string(got.Body) != "amount=5&tags=a&tags=b" || got.Header.Get("Content-Type") != "application/x-www-form-urlencoded" {
		t.Fatalf("body %q type %q", got.Body, got.Header.Get("Content-Type"))
	}
}

func TestScriptServerExhausted(t *testing.T) {
	s := serve(t)
	res, err := http.Get(s.URL + "/x")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	_ = res.Body.Close()
	if res.StatusCode != 599 || string(body) != "script exhausted" {
		t.Fatalf("%d %q", res.StatusCode, body)
	}
}
