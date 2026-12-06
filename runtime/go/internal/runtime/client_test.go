package runtime

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"
)

// noSleep skips backoff waits so retry tests run in milliseconds.
func noSleep() Option {
	return func(c *config) { c.sleep = func(ctx context.Context, _ time.Duration) error { return ctx.Err() } }
}

func server(t *testing.T, responses ...ScriptedResponse) *ScriptServer {
	t.Helper()
	s, err := NewScriptServer(responses...)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s
}

func testConstants(url string) Constants {
	c := KitConstants
	c.BaseURL = url
	return c
}

func client(t *testing.T, constants Constants, opts ...Option) *Client {
	t.Helper()
	c, err := New(constants, append([]Option{noSleep(), WithAPIKey("sk_test_123")}, opts...)...)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func json200(body string) ScriptedResponse {
	return ScriptedResponse{Status: 200, Header: http.Header{"Content-Type": {"application/json"}}, Body: body}
}

func status(code int, body string, header ...string) ScriptedResponse {
	h := http.Header{"Content-Type": {"application/json"}}
	for i := 0; i+1 < len(header); i += 2 {
		h.Set(header[i], header[i+1])
	}
	return ScriptedResponse{Status: code, Header: h, Body: body}
}

var getItem = &Operation{ID: "items.get", Method: "get", Path: "/v1/items/{id}", Fields: []Param{{Wire: "id", In: "path"}}, Response: "json", Retry: "safe"}

func TestCallBuildsTheRequestFromTheDescriptor(t *testing.T) {
	s := server(t, json200(`{"id":"it_1"}`))
	constants := testConstants(s.URL)
	constants.APIVersion = &APIVersion{Header: "X-Api-Version", Value: "2024-01-01"}
	c := client(t, constants, WithHeader("X-Team", "core"))
	op := &Operation{
		ID: "items.search", Method: "get", Path: "/v1/items/{id}", Response: "json", Retry: "safe",
		Fields: []Param{
			{Wire: "id", In: "path"},
			{Wire: "tags", In: "query"},
			{Wire: "ids", In: "query", Explode: Ptr(false)},
			{Wire: "colors", In: "query", Style: "pipeDelimited", Explode: Ptr(false)},
			{Wire: "filter", In: "query", Style: "deepObject"},
			{Wire: "X-Trace", In: "header"},
		},
		DispatchQuery: map[string]string{"kind": "fixed"},
	}
	in := Input{
		Path:   []any{"a/b c"},
		Query:  map[string]any{"tags": []string{"x", "y"}, "ids": []int{1, 2}, "colors": []string{"red", "blue"}, "filter": map[string]any{"status": "open"}, "limit": 0},
		Header: map[string]string{"X-Trace": "t1"},
	}
	var out struct {
		ID string `json:"id"`
	}
	if err := c.Call(context.Background(), op, in, &out, WithAPIVersion("2025-01-01")); err != nil {
		t.Fatal(err)
	}
	if out.ID != "it_1" {
		t.Fatalf("decoded %+v", out)
	}
	req := s.Requests()[0]
	if req.Path != "/v1/items/a%2Fb%20c" {
		t.Fatalf("path %s", req.Path)
	}
	for _, part := range []string{"tags=x", "tags=y", "ids=1,2", "colors=red%7Cblue", "filter%5Bstatus%5D=open", "kind=fixed", "limit=0"} {
		if !strings.Contains(req.RawQuery, part) {
			t.Fatalf("query %s lacks %s", req.RawQuery, part)
		}
	}
	checks := map[string]string{
		"Authorization": "Bearer sk_test_123", "X-Trace": "t1", "X-Team": "core", "X-Api-Version": "2025-01-01",
		"User-Agent": "harbor-go/0.1.0", "X-Harbor-Client-Lang": "go", "X-Harbor-Client-Package-Version": "0.1.0", "Accept": "application/json",
	}
	for name, want := range checks {
		if got := req.Header.Get(name); got != want {
			t.Errorf("header %s: expected %q, got %q", name, want, got)
		}
	}
}

func TestPlatformHeadersOffWithoutPrefix(t *testing.T) {
	s := server(t, json200(`{}`))
	constants := testConstants(s.URL)
	constants.PlatformHeaderPrefix = ""
	if err := client(t, constants).Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil); err != nil {
		t.Fatal(err)
	}
	for name := range s.Requests()[0].Header {
		if strings.HasPrefix(strings.ToLower(name), "x-harbor-client-") {
			t.Fatalf("platform header %s sent with the prefix off", name)
		}
	}
}

func TestPathDotSegmentsRefused(t *testing.T) {
	s := server(t)
	c := client(t, testConstants(s.URL))
	for _, value := range []string{"", ".", "..", "%2e%2e", "%2E."} {
		err := c.Call(context.Background(), getItem, Input{Path: []any{value}}, nil)
		if !IsValidationError(err) {
			t.Fatalf("%q: expected a validation error, got %v", value, err)
		}
	}
	if len(s.Requests()) != 0 {
		t.Fatal("a refused path reached the server")
	}
}

func TestReadsRetryWithAttemptHeader(t *testing.T) {
	s := server(t, status(503, `{}`), status(503, `{}`), json200(`{"id":"ok"}`))
	var retries []RetryInfo
	c := client(t, testConstants(s.URL), WithHooks(Hooks{OnRetry: func(_ HookContext, info RetryInfo) { retries = append(retries, info) }}))
	if err := c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil); err != nil {
		t.Fatal(err)
	}
	reqs := s.Requests()
	if len(reqs) != 3 || reqs[0].Header.Get("X-Retry-Count") != "" || reqs[2].Header.Get("X-Retry-Count") != "2" {
		t.Fatalf("attempt headers wrong over %d requests", len(reqs))
	}
	if len(retries) != 2 {
		t.Fatalf("OnRetry ran %d times", len(retries))
	}
}

func TestShouldRetryHeaderAndMaxRetries(t *testing.T) {
	s := server(t, status(503, `{}`, "X-Should-Retry", "false"), status(400, `{}`, "X-Should-Retry", "true"), json200(`{}`))
	c := client(t, testConstants(s.URL))
	err := c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil)
	var apiErr *APIError
	if !errors.As(err, &apiErr) || apiErr.Retryable || !IsServerError(err) || len(s.Requests()) != 1 {
		t.Fatalf("x-should-retry false: %v after %d requests", err, len(s.Requests()))
	}
	if err := c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil); err != nil || len(s.Requests()) != 3 {
		t.Fatalf("x-should-retry true: %v after %d requests", err, len(s.Requests()))
	}
}

var createItem = &Operation{
	ID: "items.create", Method: "post", Path: "/v1/items", Response: "json", Retry: "with-key",
	Body: &Body{Encoding: "json", ContentType: "application/json"}, Idempotency: &Idempotency{Header: "Idempotency-Key"},
}

func TestUnkeyedWriteSentOnceByDefault(t *testing.T) {
	s := server(t, status(503, `{}`), json200(`{}`))
	err := client(t, testConstants(s.URL)).Call(context.Background(), createItem, Input{Body: map[string]any{"name": "a"}}, nil)
	if !IsServerError(err) || len(s.Requests()) != 1 || s.Requests()[0].Header.Get("Idempotency-Key") != "" {
		t.Fatalf("unkeyed write: %v, %d requests", err, len(s.Requests()))
	}
}

func TestMintedKeyReusedAcrossAttempts(t *testing.T) {
	s := server(t, status(500, `{}`), status(502, `{}`), json200(`{}`))
	op := *createItem
	op.Idempotency = &Idempotency{Header: "Idempotency-Key", Mint: true}
	if err := client(t, testConstants(s.URL)).Call(context.Background(), &op, Input{Body: map[string]any{"name": "a"}}, nil); err != nil {
		t.Fatal(err)
	}
	reqs := s.Requests()
	key := reqs[0].Header.Get("Idempotency-Key")
	if !regexp.MustCompile(`^harbor-retry-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`).MatchString(key) {
		t.Fatalf("minted key %q", key)
	}
	for _, req := range reqs {
		if req.Header.Get("Idempotency-Key") != key {
			t.Fatal("the key changed across attempts")
		}
	}
}

func TestCallerKeyAllowsRetry(t *testing.T) {
	s := server(t, status(503, `{}`), json200(`{}`))
	if err := client(t, testConstants(s.URL)).Call(context.Background(), createItem, Input{Body: map[string]any{}}, nil, WithIdempotencyKey("ik_1")); err != nil {
		t.Fatal(err)
	}
	if len(s.Requests()) != 2 || s.Requests()[1].Header.Get("Idempotency-Key") != "ik_1" {
		t.Fatal("caller key not reused")
	}
}

func TestRetryBudget(t *testing.T) {
	var b retryBudget
	limit := RetryBudgetLimit{WindowMs: 1000, MaxRetries: 2}
	now := time.Now()
	if !b.take(now, limit) || !b.take(now, limit) || b.take(now, limit) {
		t.Fatal("budget did not cap at 2")
	}
	if !b.take(now.Add(2*time.Second), limit) {
		t.Fatal("budget did not refill after the window")
	}
}

func TestMissingCredentialAtConstruction(t *testing.T) {
	constants := KitConstants
	constants.AuthRequired = true
	constants.CredentialEnv = "LOCKSTEP_TEST_UNSET_KEY"
	constants.AuthSchemes = []AuthScheme{{ID: "bearer", Placement: Placement{Kind: "bearer"}, Env: "LOCKSTEP_TEST_UNSET_KEY"}}
	_, err := New(constants)
	var missing *MissingCredentialError
	if !errors.As(err, &missing) || !IsMissingCredential(err) || !strings.Contains(err.Error(), "LOCKSTEP_TEST_UNSET_KEY") {
		t.Fatalf("expected a MissingCredentialError naming the variable, got %v", err)
	}
	t.Setenv("LOCKSTEP_TEST_UNSET_KEY", "from-env")
	if _, err := New(constants); err != nil {
		t.Fatalf("env credential refused: %v", err)
	}
}

func TestAuthPlacementsAndFallback(t *testing.T) {
	s := server(t, json200(`{}`), json200(`{}`), json200(`{}`))
	constants := testConstants(s.URL)
	constants.AuthSchemes = []AuthScheme{
		{ID: "basic", Placement: Placement{Kind: "basic"}},
		{ID: "key", Placement: Placement{Kind: "query", Name: "api_key"}, Env: "OTHER_KEY"},
		{ID: "tenant", Placement: Placement{Kind: "header", Name: "X-Tenant"}, Env: "OTHER_TENANT"},
	}
	c, err := New(constants, WithCredential("username", "u"), WithCredential("password", "p"), WithCredential("key", "qk"), WithCredential("tenant", "tn"))
	if err != nil {
		t.Fatal(err)
	}
	op := *getItem
	op.Auth = [][]string{{"basic"}}
	_ = c.Call(context.Background(), &op, Input{Path: []any{"1"}}, nil)
	op.Auth = [][]string{{"key", "tenant"}}
	_ = c.Call(context.Background(), &op, Input{Path: []any{"1"}}, nil)
	reqs := s.Requests()
	if reqs[0].Header.Get("Authorization") != "Basic dTpw" || !strings.Contains(reqs[1].RawQuery, "api_key=qk") || reqs[1].Header.Get("X-Tenant") != "tn" {
		t.Fatal("placements wrong")
	}
	fallback := testConstants(s.URL)
	fallback.AuthSchemes, fallback.DefaultAuth = nil, nil
	fallback.AuthFallback = &AuthFallback{Placement: Placement{Kind: "bearer"}, Env: "LOCKSTEP_TEST_FALLBACK"}
	if err := client(t, fallback).Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil); err != nil {
		t.Fatal(err)
	}
	if got := s.Requests()[2].Header.Get("Authorization"); got != "Bearer sk_test_123" {
		t.Fatalf("fallback sent %q", got)
	}
}

// A credential replaces a header the runtime sets itself (a key sent as User-Agent), and a header the caller set
// (a client header, a per-call header) outranks the credential.
func TestCredentialHeaderPrecedence(t *testing.T) {
	s := server(t, json200(`{}`), json200(`{}`), json200(`{}`))
	constants := testConstants(s.URL)
	constants.AuthSchemes = []AuthScheme{{ID: "agent", Placement: Placement{Kind: "header", Name: "User-Agent"}, Env: "OTHER_AGENT"}}
	constants.DefaultAuth = [][]string{{"agent"}}
	op := *getItem
	op.Auth = nil
	if err := client(t, constants, WithCredential("agent", "agent-key")).Call(context.Background(), &op, Input{Path: []any{"1"}}, nil); err != nil {
		t.Fatal(err)
	}
	if err := client(t, constants, WithCredential("agent", "agent-key"), WithHeader("User-Agent", "client-set")).Call(context.Background(), &op, Input{Path: []any{"1"}}, nil); err != nil {
		t.Fatal(err)
	}
	if err := client(t, constants, WithCredential("agent", "agent-key")).Call(context.Background(), &op, Input{Path: []any{"1"}}, nil, WithHeader("User-Agent", "call-set")); err != nil {
		t.Fatal(err)
	}
	got := []string{}
	for _, req := range s.Requests() {
		got = append(got, req.Header.Get("User-Agent"))
	}
	if strings.Join(got, ",") != "agent-key,client-set,call-set" {
		t.Fatalf("User-Agent sent %q", got)
	}
}

func TestSameOriginRedirectKeepsAuthCrossOriginJSONRefused(t *testing.T) {
	other := server(t, json200(`{"leak":true}`))
	s := server(t,
		ScriptedResponse{Status: 302, Header: http.Header{"Location": {"/v1/items/2"}}},
		json200(`{"id":"2"}`),
		ScriptedResponse{Status: 302, Header: http.Header{"Location": {other.URL + "/x"}}},
	)
	c := client(t, testConstants(s.URL))
	if err := c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil); err != nil {
		t.Fatal(err)
	}
	if s.Requests()[1].Header.Get("Authorization") == "" {
		t.Fatal("same-origin redirect dropped the credential")
	}
	err := c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil)
	if !IsRedirectRefused(err) || len(other.Requests()) != 0 || len(s.Requests()) != 3 {
		t.Fatalf("cross-origin JSON redirect: %v, other origin saw %d, %d attempts", err, len(other.Requests()), len(s.Requests()))
	}
}

func TestCrossOriginDownloadDropsCredentials(t *testing.T) {
	other := server(t, ScriptedResponse{Status: 200, Header: http.Header{"Content-Type": {"application/octet-stream"}}, Body: "blob"})
	s := server(t, ScriptedResponse{Status: 302, Header: http.Header{"Location": {other.URL + "/blob"}}})
	op := &Operation{ID: "files.download", Method: "get", Path: "/v1/files/{id}", Fields: []Param{{Wire: "id", In: "path"}}, Response: "bytes", Retry: "safe"}
	var data []byte
	if err := client(t, testConstants(s.URL)).Call(context.Background(), op, Input{Path: []any{"f"}}, &data); err != nil {
		t.Fatal(err)
	}
	if string(data) != "blob" || other.Requests()[0].Header.Get("Authorization") != "" {
		t.Fatal("download redirect leaked the credential or lost the body")
	}
}

// A 3xx the runtime does not follow (a 302 with no Location, a 304) is the
// answer, as TypeScript and Python read it: only a status of 400 or more is an
// error. GitHub declares such a 302 as the success of its log and archive
// downloads.
func TestUnfollowedRedirectIsTheAnswer(t *testing.T) {
	s := server(t, ScriptedResponse{Status: 302}, ScriptedResponse{Status: 304})
	c := client(t, testConstants(s.URL))
	op := &Operation{ID: "files.download", Method: "get", Path: "/v1/files/{id}", Fields: []Param{{Wire: "id", In: "path"}}, Response: "bytes", Retry: "safe"}
	var data []byte
	if err := c.Call(context.Background(), op, Input{Path: []any{"f"}}, &data); err != nil || len(data) != 0 {
		t.Fatalf("302 with no Location: %v, %d bytes", err, len(data))
	}
	var item map[string]any
	if err := c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, &item); err != nil || item != nil {
		t.Fatalf("304: %v, %v", err, item)
	}
	if len(s.Requests()) != 2 {
		t.Fatalf("%d requests, want 2 (no retry)", len(s.Requests()))
	}
}

func TestErrorFieldsAndRedaction(t *testing.T) {
	s := server(t, status(401, `{"error":{"type":"invalid_key","message":"The key sk_test_123 is not valid"}}`, "X-Github-Request-Id", "GH:1"))
	err := client(t, testConstants(s.URL)).Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil)
	var apiErr *APIError
	if !errors.As(err, &apiErr) || !IsUnauthorized(err) {
		t.Fatalf("expected a 401 APIError, got %v", err)
	}
	if apiErr.Code != "invalid_key" || apiErr.RequestID != "GH:1" || apiErr.Retryable {
		t.Fatalf("fields %+v", apiErr)
	}
	for _, text := range []string{err.Error(), apiErr.GoString()} {
		if strings.Contains(text, "sk_test_123") {
			t.Fatalf("the credential leaked into %q", text)
		}
	}
	if !strings.Contains(err.Error(), "401 invalid_key") || !strings.Contains(err.Error(), "request id GH:1") {
		t.Fatalf("message %q", err.Error())
	}
}

func TestConnectionErrorKeepsQuerySecretOut(t *testing.T) {
	s := server(t)
	url := s.URL
	_ = s.Close()
	constants := testConstants(url)
	constants.AuthSchemes = []AuthScheme{{ID: "q", Placement: Placement{Kind: "query", Name: "api_key"}}}
	constants.DefaultAuth = [][]string{{"q"}}
	err := client(t, constants, WithMaxRetries(0)).Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil)
	if !IsConnectionError(err) || strings.Contains(err.Error(), "sk_test_123") {
		t.Fatalf("connection error %v", err)
	}
}

func TestTimeoutKindAndRetry(t *testing.T) {
	s := server(t, ScriptedResponse{Status: 200, Body: "{}", Delay: 2 * time.Second}, json200(`{"id":"late"}`))
	var out map[string]any
	if err := client(t, testConstants(s.URL), WithTimeout(100*time.Millisecond)).Call(context.Background(), getItem, Input{Path: []any{"1"}}, &out); err != nil {
		t.Fatal(err)
	}
	if out["id"] != "late" || len(s.Requests()) != 2 {
		t.Fatal("the timed-out attempt was not retried")
	}
	s2 := server(t, ScriptedResponse{Status: 200, Body: "{}", Delay: 2 * time.Second})
	err := client(t, testConstants(s2.URL), WithTimeout(100*time.Millisecond), WithMaxRetries(0)).Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil)
	if !IsTimeout(err) {
		t.Fatalf("expected a timeout, got %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := client(t, testConstants(s2.URL)).Call(ctx, getItem, Input{Path: []any{"1"}}, nil); !IsAborted(err) {
		t.Fatalf("expected an abort, got %v", err)
	}
}

func TestDecodeByContentType(t *testing.T) {
	s := server(t,
		ScriptedResponse{Status: 200, Header: http.Header{"Content-Type": {"application/octet-stream"}}, Body: "\x89PNG"},
		ScriptedResponse{Status: 200, Header: http.Header{"Content-Type": {"text/plain"}}, Body: "hello"},
		json200(`{"id":"w","color":"blue","inner":{"a":1,"b":2},"list":[{"a":1,"z":true}]}`),
		json200(`{"id":`),
	)
	c := client(t, testConstants(s.URL))
	var raw any
	if err := c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, &raw); err != nil {
		t.Fatal(err)
	}
	if data, ok := raw.([]byte); !ok || string(data) != "\x89PNG" {
		t.Fatalf("undeclared binary decoded as %T", raw)
	}
	var text any
	if err := c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, &text); err != nil || text != "hello" {
		t.Fatalf("text: %v %v", text, err)
	}
	type inner struct {
		A           int                        `json:"a"`
		ExtraFields map[string]json.RawMessage `json:"-"`
	}
	var widget struct {
		ID          string                     `json:"id"`
		Inner       inner                      `json:"inner"`
		List        []inner                    `json:"list"`
		ExtraFields map[string]json.RawMessage `json:"-"`
	}
	if err := c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, &widget); err != nil {
		t.Fatal(err)
	}
	if string(widget.ExtraFields["color"]) != `"blue"` || string(widget.Inner.ExtraFields["b"]) != "2" || string(widget.List[0].ExtraFields["z"]) != "true" {
		t.Fatalf("extra fields not kept: %+v", widget)
	}
	if err := c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, &raw); !IsDecodeError(err) {
		t.Fatalf("malformed JSON: %v", err)
	}
}

var listItems = &Operation{
	ID: "items.list", Method: "get", Path: "/v1/items", Response: "json", Retry: "safe",
	Fields: []Param{{Wire: "cursor", In: "query"}, {Wire: "limit", In: "query"}},
	Page: &PageSpec{Items: []any{"data"}, Limit: &Slot{In: "query", Name: "limit"},
		Step: PageStep{Kind: "cursor", Param: &Slot{In: "query", Name: "cursor"}, Next: []any{"next_cursor"}, Done: []any{"has_more"}}},
}

func TestPaginateIsLazyAndResumesFromAToken(t *testing.T) {
	s := server(t,
		json200(`{"data":[{"id":"a"},{"id":"b"}],"next_cursor":"c2","has_more":true}`),
		json200(`{"data":[{"id":"c"}],"next_cursor":null,"has_more":false}`),
	)
	c := client(t, testConstants(s.URL))
	pager := Paginate[map[string]any](context.Background(), c, listItems, Input{Query: map[string]any{"limit": 2}})
	if len(s.Requests()) != 0 {
		t.Fatal("Paginate sent a request before Next")
	}
	var ids []string
	for item, err := range pager.All() {
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, item["id"].(string))
	}
	if strings.Join(ids, ",") != "a,b,c" || !strings.Contains(s.Requests()[1].RawQuery, "cursor=c2") || !strings.Contains(s.Requests()[1].RawQuery, "limit=2") {
		t.Fatalf("walked %v; second query %s", ids, s.Requests()[1].RawQuery)
	}
}

func TestPageTokenRoundTrip(t *testing.T) {
	s := server(t,
		json200(`{"data":[{"id":"a"}],"next_cursor":"c2","has_more":true}`),
		json200(`{"data":[{"id":"b"}],"has_more":false}`),
	)
	c := client(t, testConstants(s.URL))
	page, err := List[map[string]any](context.Background(), c, listItems, Input{})
	if err != nil || !page.HasNextPage() {
		t.Fatalf("first page: %v", err)
	}
	next, err := List[map[string]any](context.Background(), c, listItems, Input{}, WithPageToken(page.NextPageToken()))
	if err != nil || next.HasNextPage() || next.NextPageToken() != "" || !strings.Contains(s.Requests()[1].RawQuery, "cursor=c2") {
		t.Fatalf("resume: %v", err)
	}
}

func TestAPageListWithADeclaredNextSendsStartAndStopsOnNullOrTheSamePage(t *testing.T) {
	s := server(t,
		json200(`{"data":[{"id":"p1"}],"nextPage":2}`),
		json200(`{"data":[{"id":"p2"}],"nextPage":null}`),
		json200(`{"data":[{"id":"stuck"}],"nextPage":1}`),
	)
	op := &Operation{ID: "things.list", Method: "get", Path: "/v1/things", Response: "json", Retry: "safe",
		Fields: []Param{{Wire: "page", In: "query"}},
		Page:   &PageSpec{Items: []any{"data"}, Step: PageStep{Kind: "page", Param: &Slot{In: "query", Name: "page"}, Start: 1, Next: []any{"nextPage"}}}}
	c := client(t, testConstants(s.URL))
	walk := func() []string {
		var ids []string
		for item, err := range Paginate[map[string]any](context.Background(), c, op, Input{}).All() {
			if err != nil {
				t.Fatal(err)
			}
			ids = append(ids, item["id"].(string))
		}
		return ids
	}
	if ids := walk(); strings.Join(ids, ",") != "p1,p2" {
		t.Fatalf("walked %v", ids)
	}
	if ids := walk(); strings.Join(ids, ",") != "stuck" {
		t.Fatalf("walked %v", ids)
	}
	var sent []string
	for _, r := range s.Requests() {
		sent = append(sent, r.RawQuery)
	}
	if strings.Join(sent, " ") != "page=1 page=2 page=1" {
		t.Fatalf("sent %v", sent)
	}
}

func TestAPageThatRepeatsThePreviousItemsFailsClosed(t *testing.T) {
	steps := []PageStep{
		{Kind: "cursor", Param: &Slot{In: "query", Name: "cursor"}, Next: []any{"next_cursor"}},
		{Kind: "page", Param: &Slot{In: "query", Name: "page"}, Start: 1},
		{Kind: "offset", Param: &Slot{In: "query", Name: "offset"}},
	}
	for _, step := range steps {
		// A fresh cursor on every page, so only the repeated items show the server made no progress.
		s := server(t,
			json200(`{"data":[{"id":"same"}],"next_cursor":"c1"}`),
			json200(`{"data":[{"id":"same"}],"next_cursor":"c2"}`),
			json200(`{"data":[{"id":"same"}],"next_cursor":"c3"}`),
		)
		op := &Operation{ID: "items.list", Method: "get", Path: "/v1/items", Response: "json", Retry: "safe",
			Fields: []Param{{Wire: step.Param.Name, In: "query"}}, Page: &PageSpec{Items: []any{"data"}, Step: step}}
		c := client(t, testConstants(s.URL))
		var err error
		for _, e := range Paginate[map[string]any](context.Background(), c, op, Input{}).All() {
			if e != nil {
				err = e
			}
		}
		if !IsDecodeError(err) || !strings.Contains(err.Error(), "pagination made no progress: repeated page") || len(s.Requests()) != 2 {
			t.Fatalf("%s: err %v after %d requests", step.Kind, err, len(s.Requests()))
		}
	}
}

func TestACursorCycleFailsClosedOnTheFirstRepeatedRequest(t *testing.T) {
	// B, A, B: no next request equals the one just sent, but the third names a request this walk already sent.
	s := server(t,
		json200(`{"data":[{"id":"a"}],"next":"B"}`),
		json200(`{"data":[{"id":"b"}],"next":"A"}`),
		json200(`{"data":[{"id":"c"}],"next":"B"}`),
		json200(`{"data":[{"id":"d"}],"next":"A"}`),
	)
	op := &Operation{ID: "items.list", Method: "get", Path: "/v1/items", Response: "json", Retry: "safe",
		Fields: []Param{{Wire: "cursor", In: "query"}},
		Page:   &PageSpec{Items: []any{"data"}, Step: PageStep{Kind: "cursor", Param: &Slot{In: "query", Name: "cursor"}, Next: []any{"next"}}}}
	c := client(t, testConstants(s.URL))
	var ids []string
	var err error
	for item, e := range Paginate[map[string]any](context.Background(), c, op, Input{}).All() {
		if e != nil {
			err = e
			break
		}
		ids = append(ids, item["id"].(string))
		if len(ids) >= 20 {
			break
		}
	}
	if !IsDecodeError(err) || err == nil || !strings.Contains(err.Error(), "pagination made no progress: repeated request") {
		t.Fatalf("err %v", err)
	}
	if strings.Join(ids, ",") != "a,b,c" {
		t.Fatalf("walked %v", ids)
	}
	var sent []string
	for _, r := range s.Requests() {
		sent = append(sent, r.RawQuery)
	}
	if strings.Join(sent, " ") != " cursor=B cursor=A" {
		t.Fatalf("sent %q", sent)
	}
}

func TestACursorWhoseNextIsALinkFollowsTheLinkQueryAndAnotherPathEnds(t *testing.T) {
	s := server(t,
		json200(`{"data":[{"id":"first"}],"next":"items?cursor=B&snapshot=xyz&limit=1"}`),
		json200(`{"data":[{"id":"second"}],"next":null}`),
		json200(`{"data":[{"id":"away"}],"next":"/v1/elsewhere?cursor=B"}`),
	)
	op := &Operation{ID: "items.list", Method: "get", Path: "/v1/items", Response: "json", Retry: "safe",
		Fields: []Param{{Wire: "cursor", In: "query"}, {Wire: "limit", In: "query"}},
		Page:   &PageSpec{Items: []any{"data"}, Step: PageStep{Kind: "cursor", Param: &Slot{In: "query", Name: "cursor"}, Next: []any{}}}}
	c := client(t, testConstants(s.URL))
	walk := func(in Input) []string {
		var ids []string
		for item, err := range Paginate[map[string]any](context.Background(), c, op, in).All() {
			if err != nil {
				t.Fatal(err)
			}
			ids = append(ids, item["id"].(string))
		}
		return ids
	}
	if ids := walk(Input{Query: map[string]any{"limit": 2}}); strings.Join(ids, ",") != "first,second" {
		t.Fatalf("walked %v", ids)
	}
	if ids := walk(Input{}); strings.Join(ids, ",") != "away" {
		t.Fatalf("walked %v", ids)
	}
	var sent []string
	for _, r := range s.Requests() {
		query, _ := url.ParseQuery(r.RawQuery)
		sent = append(sent, r.Path+"?"+query.Encode())
	}
	// The link's whole query replaces the query (Go encodes it in key order).
	if strings.Join(sent, " ") != "/v1/items?limit=2 /v1/items?cursor=B&limit=1&snapshot=xyz /v1/items?" {
		t.Fatalf("sent %v", sent)
	}
}

// GitHub's after, cursor and since lists name a cursor input and no response
// field; their next page is in the Link header, followed on this origin only.
func TestACursorWithNoNamedFieldGoesOnInTheLinkHeaderOnThisOriginOnly(t *testing.T) {
	other := server(t, json200(`[{"id":99}]`))
	s := server(t,
		status(200, `[{"id":1}]`, "Link", `</v1/items?since=46>; rel="next"`),
		json200(`[{"id":46}]`),
		status(200, `[{"id":2}]`, "Link", "<"+other.URL+`/v1/items?since=2>; rel="next"`),
	)
	op := &Operation{ID: "users.list", Method: "get", Path: "/v1/items", Response: "json", Retry: "safe",
		Fields: []Param{{Wire: "since", In: "query"}},
		Page:   &PageSpec{Items: []any{}, Step: PageStep{Kind: "cursor", Param: &Slot{In: "query", Name: "since"}, Next: []any{}}}}
	c := client(t, testConstants(s.URL))
	walk := func() []string {
		var ids []string
		for item, err := range Paginate[map[string]any](context.Background(), c, op, Input{}).All() {
			if err != nil {
				t.Fatal(err)
			}
			ids = append(ids, fmt.Sprint(item["id"]))
		}
		return ids
	}
	if ids := walk(); strings.Join(ids, ",") != "1,46" {
		t.Fatalf("walked %v", ids)
	}
	if ids := walk(); strings.Join(ids, ",") != "2" {
		t.Fatalf("walked %v", ids)
	}
	var sent []string
	for _, r := range s.Requests() {
		sent = append(sent, r.Path+"?"+r.RawQuery)
	}
	if strings.Join(sent, " ") != "/v1/items? /v1/items?since=46 /v1/items?" || len(other.Requests()) != 0 {
		t.Fatalf("sent %v, other origin saw %d", sent, len(other.Requests()))
	}
}

func TestTheBodyOptionSendsTheWholeBodyAndANilBodyIsNoBody(t *testing.T) {
	s := server(t, json200(`{}`), json200(`{}`), json200(`{}`), json200(`{}`), json200(`{}`), json200(`{}`))
	op := &Operation{ID: "notes.create", Method: "post", Path: "/v1/notes", Response: "json", Retry: "never", Body: &Body{Encoding: "json", ContentType: "application/json"}}
	c := client(t, testConstants(s.URL))
	type note struct {
		Note string `json:"note,omitempty"`
	}
	calls := []struct {
		in   Input
		opts []Option
	}{
		{Input{}, nil},
		{Input{Body: (*note)(nil)}, nil},
		{Input{}, []Option{WithBody(map[string]any{})}},
		{Input{}, []Option{WithBody(JSONNull)}},
		{Input{Body: &note{Note: "a"}}, nil},
		// The option replaces the body fields: it is the whole body.
		{Input{Body: &note{Note: "a"}}, []Option{WithBody(JSONNull)}},
	}
	for _, call := range calls {
		var out map[string]any
		if err := c.Call(context.Background(), op, call.in, &out, call.opts...); err != nil {
			t.Fatal(err)
		}
	}
	var sent []string
	for _, r := range s.Requests() {
		sent = append(sent, string(r.Body)+"|"+r.Header.Get("Content-Type"))
	}
	want := `| | {}|application/json null|application/json {"note":"a"}|application/json null|application/json`
	if strings.Join(sent, " ") != want {
		t.Fatalf("sent %q", sent)
	}
}

func TestDoSendsJSONNullAsTheBodyOrThroughTheBodyOption(t *testing.T) {
	s := server(t, json200(`{}`), json200(`{}`), json200(`{}`), json200(`{}`))
	c := client(t, testConstants(s.URL))
	calls := []struct {
		in   Input
		opts []Option
	}{
		{Input{Body: JSONNull}, nil},
		{Input{}, []Option{WithBody(JSONNull)}},
		{Input{Body: map[string]any{"note": "a"}}, nil},
		{Input{}, nil},
	}
	for _, call := range calls {
		var out map[string]any
		if err := c.Do(context.Background(), "POST", "/v1/notes", call.in, &out, call.opts...); err != nil {
			t.Fatal(err)
		}
	}
	var sent []string
	for _, r := range s.Requests() {
		sent = append(sent, string(r.Body)+"|"+r.Header.Get("Content-Type"))
	}
	want := `null|application/json null|application/json {"note":"a"}|application/json |`
	if strings.Join(sent, " ") != want {
		t.Fatalf("sent %q", sent)
	}
}

func TestStreamDialect(t *testing.T) {
	sse := http.Header{"Content-Type": {"text/event-stream"}}
	s := server(t,
		ScriptedResponse{Status: 200, Header: sse, Body: "data: {\"n\":1}\n\nevent: ping\ndata: {}\n\ndata: plain\n\ndata: [DONE]\n\ndata: {\"n\":9}\n\n"},
		ScriptedResponse{Status: 200, Header: sse, Body: "event: error\ndata: {\"error\":{\"type\":\"overloaded\",\"message\":\"busy\"}}\n\n"},
	)
	c := client(t, testConstants(s.URL))
	op := &Operation{ID: "events.list", Method: "get", Path: "/v1/events", Response: "sse", Retry: "safe"}
	stream, err := OpenStream[any](context.Background(), c, op, Input{})
	if err != nil {
		t.Fatal(err)
	}
	var got []any
	for stream.Next() {
		got = append(got, stream.Current())
	}
	if stream.Err() != nil || len(got) != 2 || got[1] != "plain" {
		t.Fatalf("events %v, err %v", got, stream.Err())
	}
	if s.Requests()[0].Header.Get("Accept") != "text/event-stream" {
		t.Fatal("accept")
	}
	stream, err = OpenStream[any](context.Background(), c, op, Input{})
	if err != nil {
		t.Fatal(err)
	}
	for stream.Next() {
	}
	var apiErr *APIError
	if !errors.As(stream.Err(), &apiErr) || !IsStreamError(stream.Err()) || apiErr.Code != "overloaded" || apiErr.Message != "busy" {
		t.Fatalf("error event: %v", stream.Err())
	}
}

func TestOAuthTokenCachedAndRefreshedOn401(t *testing.T) {
	s := server(t,
		json200(`{"access_token":"tok_1","expires_in":3600}`),
		status(401, `{}`),
		json200(`{"access_token":"tok_2","expires_in":3600}`),
		json200(`{"id":"1"}`),
		json200(`{"id":"2"}`),
	)
	constants := testConstants(s.URL)
	constants.OAuth = &OAuthSettings{TokenURL: "/oauth/token", ClientIDEnv: "LOCKSTEP_TEST_CID", ClientSecretEnv: "LOCKSTEP_TEST_CSEC"}
	c, err := New(constants, noSleep(), WithClientCredentials("cid", "csec"))
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil); err != nil {
			t.Fatal(err)
		}
	}
	reqs := s.Requests()
	if len(reqs) != 5 || reqs[0].Path != "/oauth/token" || !bytes.Contains(reqs[0].Body, []byte("grant_type=client_credentials")) {
		t.Fatalf("token flow: %d requests", len(reqs))
	}
	if reqs[1].Header.Get("Authorization") != "Bearer tok_1" || reqs[3].Header.Get("Authorization") != "Bearer tok_2" || reqs[4].Header.Get("Authorization") != "Bearer tok_2" {
		t.Fatal("tokens not placed, refreshed or reused")
	}
}

func TestOAuthSingleFlight(t *testing.T) {
	s := server(t,
		ScriptedResponse{Status: 200, Header: http.Header{"Content-Type": {"application/json"}}, Body: `{"access_token":"tok","expires_in":3600}`, Delay: 200 * time.Millisecond},
		json200(`{}`), json200(`{}`),
	)
	constants := testConstants(s.URL)
	constants.OAuth = &OAuthSettings{TokenURL: "/oauth/token"}
	c, err := New(constants, WithClientCredentials("cid", "csec"))
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for range 2 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_ = c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil)
		}()
	}
	wg.Wait()
	tokens := 0
	for _, req := range s.Requests() {
		if req.Path == "/oauth/token" {
			tokens++
		}
	}
	if tokens != 1 {
		t.Fatalf("%d token fetches for two concurrent calls", tokens)
	}
}

func TestHooksLoggerAndRequestID(t *testing.T) {
	s := server(t, json200(`{}`), status(404, `{}`))
	var order []string
	var buf bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug}))
	hooks := Hooks{
		BeforeRequest: func(ctx HookContext, req *http.Request) error {
			order = append(order, "before:"+ctx.OperationID)
			return nil
		},
		AfterResponse: func(ctx HookContext, res *http.Response) error { order = append(order, "after"); return nil },
		OnError:       func(ctx HookContext, err error) { order = append(order, "error") },
	}
	c := client(t, testConstants(s.URL), WithHooks(hooks), WithLogger(logger), WithQuery("trace", "on"))
	var id string
	if err := c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil, WithRequestIDInto(&id)); err != nil {
		t.Fatal(err)
	}
	_ = c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil)
	if strings.Join(order, ",") != "before:items.get,after,before:items.get,after,error" {
		t.Fatalf("hook order %v", order)
	}
	if !strings.Contains(s.Requests()[0].RawQuery, "trace=on") {
		t.Fatal("WithQuery not sent")
	}
	if !strings.Contains(buf.String(), "harbor request") || strings.Contains(buf.String(), "sk_test_123") {
		t.Fatalf("log %q", buf.String())
	}
}

func TestRequestIDIntoPerCall(t *testing.T) {
	s := server(t, status(200, `{}`, "X-Request-Id", "req_a"), status(200, `{}`, "Request-Id", "req_b"))
	c := client(t, testConstants(s.URL))
	var a, b string
	_ = c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil, WithRequestIDInto(&a))
	_ = c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil, WithRequestIDInto(&b))
	if a != "req_a" || b != "req_b" {
		t.Fatalf("request ids %q %q", a, b)
	}
}

func TestDeprecationWarnsOnce(t *testing.T) {
	s := server(t, status(200, `{}`, "Sunset", "Sat, 31 Dec 2033 23:59:59 GMT"), status(200, `{}`, "Sunset", "Sat, 31 Dec 2033 23:59:59 GMT"), json200(`{}`), json200(`{}`))
	var buf bytes.Buffer
	c := client(t, testConstants(s.URL), WithLogger(slog.New(slog.NewTextHandler(&buf, nil))))
	for range 2 {
		_ = c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil)
	}
	if strings.Count(buf.String(), "level=WARN") != 1 || !strings.Contains(buf.String(), "2033") {
		t.Fatalf("sunset warnings: %q", buf.String())
	}
	buf.Reset()
	op := *getItem
	op.ID, op.Deprecated, op.DeprecationMessage = "old.get", true, "use items.get"
	for range 2 {
		_ = c.Call(context.Background(), &op, Input{Path: []any{"1"}}, nil)
	}
	if strings.Count(buf.String(), "level=WARN") != 1 || !strings.Contains(buf.String(), "use items.get") {
		t.Fatalf("deprecated operation warnings: %q", buf.String())
	}
}

func TestWarnRenamedWarnsOncePerClient(t *testing.T) {
	var buf bytes.Buffer
	c := client(t, testConstants("http://127.0.0.1:1"), WithLogger(slog.New(slog.NewTextHandler(&buf, nil))))
	derived := c.WithOptions()
	c.WarnRenamed(context.Background(), getItem, "Items.Fetch", "Items.Get")
	derived.WarnRenamed(context.Background(), getItem, "Items.Fetch", "Items.Get")
	if strings.Count(buf.String(), "level=WARN") != 1 || !strings.Contains(buf.String(), "Items.Fetch is renamed to Items.Get") || !strings.Contains(buf.String(), getItem.ID) {
		t.Fatalf("renamed warnings: %q", buf.String())
	}
	var none *Client
	none.WarnRenamed(context.Background(), getItem, "Items.Fetch", "Items.Get")
}

func TestEnvLogLevels(t *testing.T) {
	if envLogger("") != nil || envLogger("off") != nil {
		t.Fatal("off must log nothing")
	}
	if logger := envLogger("debug"); logger == nil || !logger.Enabled(context.Background(), slog.LevelDebug) {
		t.Fatal("debug level not enabled")
	}
	if logger := envLogger("warn"); logger == nil || logger.Enabled(context.Background(), slog.LevelInfo) {
		t.Fatal("warn level logs info")
	}
	t.Setenv("HARBOR_LOG", "info")
	c, _ := New(KitConstants)
	if c.envLog == nil {
		t.Fatal("HARBOR_LOG not read")
	}
}

type fakeTracer struct {
	names  []string
	status []int
}

func (f *fakeTracer) StartSpan(ctx context.Context, name string, attrs []slog.Attr) (context.Context, func(int, error)) {
	f.names = append(f.names, name)
	return ctx, func(status int, err error) { f.status = append(f.status, status) }
}

func TestTracerSpanPerCall(t *testing.T) {
	s := server(t, json200(`{}`))
	tracer := &fakeTracer{}
	if err := client(t, testConstants(s.URL), WithTracer(tracer)).Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil); err != nil {
		t.Fatal(err)
	}
	if len(tracer.names) != 1 || tracer.names[0] != "harbor items.get" || tracer.status[0] != 200 {
		t.Fatalf("spans %v %v", tracer.names, tracer.status)
	}
}

func TestMultipartFilePartsAndStreams(t *testing.T) {
	s := server(t, json200(`{}`), status(503, `{}`))
	op := &Operation{ID: "files.upload", Method: "post", Path: "/v1/files", Response: "json", Retry: "safe",
		Body: &Body{Encoding: "multipart", ContentType: "multipart/form-data", Files: []string{"file"}}}
	c := client(t, testConstants(s.URL))
	in := Input{Body: map[string]any{"file": File{Reader: strings.NewReader("hello"), Name: "a.txt", ContentType: "text/plain"}, "purpose": "x"}}
	if err := c.Call(context.Background(), op, in, nil); err != nil {
		t.Fatal(err)
	}
	body := string(s.Requests()[0].Body)
	if !strings.Contains(body, `filename="a.txt"`) || !strings.Contains(body, "hello") || !strings.Contains(body, `name="purpose"`) {
		t.Fatalf("multipart body %q", body)
	}
	if err := c.Call(context.Background(), op, Input{Body: map[string]any{"file": map[string]any{"name": "x"}}}, nil); !IsValidationError(err) {
		t.Fatalf("an object as a file part: %v", err)
	}
	// A File with no Reader (a zero File, or one decoded from {"name": ...}) is refused, not sent as an empty part.
	if err := c.Call(context.Background(), op, Input{Body: map[string]any{"file": File{Name: "notes.txt"}}}, nil); !IsValidationError(err) || len(s.Requests()) != 1 {
		t.Fatalf("a File with no Reader: %v after %d requests", err, len(s.Requests()))
	}
	stream := Input{Body: map[string]any{"file": File{Reader: io.MultiReader(strings.NewReader("big"))}}}
	if err := c.Call(context.Background(), op, stream, nil); !IsServerError(err) || len(s.Requests()) != 2 {
		t.Fatalf("a streamed body was retried: %v after %d requests", err, len(s.Requests()))
	}
}

func TestWithOptionsLeavesTheOriginal(t *testing.T) {
	s := server(t, json200(`{}`), json200(`{}`))
	c := client(t, testConstants(s.URL))
	derived := c.WithOptions(WithHeader("X-Derived", "yes"))
	_ = derived.Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil)
	_ = c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil)
	if s.Requests()[0].Header.Get("X-Derived") != "yes" || s.Requests()[1].Header.Get("X-Derived") != "" {
		t.Fatal("WithOptions changed the original client")
	}
}

func TestWithoutHeaderDeletesADefault(t *testing.T) {
	s := server(t, json200(`{}`))
	c := client(t, testConstants(s.URL), WithHeader("X-Team", "core"))
	_ = c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil, WithoutHeader("X-Team"))
	if s.Requests()[0].Header.Get("X-Team") != "" {
		t.Fatal("the default header was sent")
	}
}

func TestVerifyWebhookNow(t *testing.T) {
	header := http.Header{}
	header.Set("webhook-id", "msg_1")
	header.Set("webhook-timestamp", "1")
	header.Set("webhook-signature", "v1,AAAA")
	err := VerifyWebhook([]byte("{}"), header, "whsec_AAAA", 0)
	var webhookErr *WebhookError
	if !errors.As(err, &webhookErr) || webhookErr.Reason != "timestamp" || !IsValidationError(err) {
		t.Fatalf("an old delivery: %v", err)
	}
}

func TestOptEncodesThreeStates(t *testing.T) {
	type params struct {
		A Opt[string] `json:"a,omitzero"`
		B Opt[string] `json:"b,omitzero"`
		C Opt[string] `json:"c,omitzero"`
	}
	data, _ := json.Marshal(params{B: Null[string](), C: Some("x")})
	if string(data) != `{"b":null,"c":"x"}` {
		t.Fatalf("encoded %s", data)
	}
}

func TestRetryAfterIsCapped(t *testing.T) {
	s := server(t, status(503, `{}`, "Retry-After", "3600"), json200(`{}`))
	var waited []time.Duration
	record := func(c *config) {
		c.sleep = func(ctx context.Context, d time.Duration) error { waited = append(waited, d); return nil }
	}
	if err := client(t, testConstants(s.URL), record).Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil); err != nil {
		t.Fatal(err)
	}
	if len(waited) != 1 || waited[0] != 60*time.Second {
		t.Fatalf("waited %v, expected the 60 s cap", waited)
	}
}

func TestPerCallQuery(t *testing.T) {
	s := server(t, json200(`{}`), json200(`{}`))
	c := client(t, testConstants(s.URL))
	_ = c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil, WithQuery("trace", "on"))
	_ = c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil)
	if !strings.Contains(s.Requests()[0].RawQuery, "trace=on") || strings.Contains(s.Requests()[1].RawQuery, "trace") {
		t.Fatal("a per-call query leaked to the next call or was not sent")
	}
}

func TestOAuthTokenRefetchedAfterExpiry(t *testing.T) {
	s := server(t,
		json200(`{"access_token":"tok_1","expires_in":10}`), json200(`{}`),
		json200(`{"access_token":"tok_2","expires_in":10}`), json200(`{}`),
	)
	constants := testConstants(s.URL)
	constants.OAuth = &OAuthSettings{TokenURL: "/oauth/token"}
	c, err := New(constants, WithClientCredentials("cid", "csec"))
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil); err != nil {
			t.Fatal(err)
		}
	}
	if got := s.Requests()[3].Header.Get("Authorization"); got != "Bearer tok_2" {
		t.Fatalf("a token inside its 30 s early window was reused: %q", got)
	}
}

func TestGraphQLSendsTheDocumentAndAnswersTheDataField(t *testing.T) {
	s := server(t, json200(`{"data":{"issue":{"id":"i_1"}}}`), json200(`{"data":null,"errors":[{"message":"Entity not found"}]}`))
	c := client(t, testConstants(s.URL))
	op := &Operation{ID: "issues.issue", Method: "post", Path: "/graphql", Body: &Body{Encoding: "json", ContentType: "application/json"}, Response: "json", Retry: "never",
		GraphQL: &GraphQL{Document: "query issue($id: String!) { issue(id: $id) { id } }", Field: "issue"}}
	var out map[string]any
	if err := c.Call(context.Background(), op, Input{Body: map[string]any{"id": "i_1"}}, &out); err != nil {
		t.Fatal(err)
	}
	if out["id"] != "i_1" {
		t.Fatalf("answer %v", out)
	}
	var sent map[string]any
	if err := json.Unmarshal(s.Requests()[0].Body, &sent); err != nil || sent["query"] != op.GraphQL.Document || sent["variables"].(map[string]any)["id"] != "i_1" {
		t.Fatalf("sent %s", s.Requests()[0].Body)
	}
	err := c.Call(context.Background(), op, Input{Body: map[string]any{"id": "nope"}}, &out)
	if !IsAPIError(err) || !strings.Contains(err.Error(), "Entity not found") {
		t.Fatalf("errors not raised: %v", err)
	}
}

func TestBasicOnTheMainVariableTakesAPIKeyAndAnEmptyPassword(t *testing.T) {
	s := server(t, json200(`{}`), json200(`{}`), json200(`{}`))
	constants := testConstants(s.URL)
	constants.AuthSchemes = []AuthScheme{{ID: "basic", Placement: Placement{Kind: "basic"}, Env: constants.CredentialEnv}}
	constants.DefaultAuth = [][]string{{"basic"}}
	for _, opts := range [][]Option{{WithAPIKey("user:pass")}, {WithAPIKey("tok")}, {WithCredential("username", "tok"), WithCredential("password", "")}} {
		c, err := New(constants, append([]Option{noSleep()}, opts...)...)
		if err != nil {
			t.Fatal(err)
		}
		if err := c.Call(context.Background(), getItem, Input{Path: []any{"1"}}, nil); err != nil {
			t.Fatal(err)
		}
	}
	want := []string{"user:pass", "tok:", "tok:"}
	for i, req := range s.Requests() {
		if got := req.Header.Get("Authorization"); got != "Basic "+base64.StdEncoding.EncodeToString([]byte(want[i])) {
			t.Fatalf("request %d sent %q", i, got)
		}
	}
}

// A list whose spec names neither the cursor field nor the items path (next: [], items: []) reads both by key,
// as the TypeScript and Python runtimes do: the rows of an object envelope, the cursor under a known name.
func TestLooseCursorAndEnvelopeRows(t *testing.T) {
	s := server(t,
		json200(`{"responseCode":0,"content":[{"id":"a"}],"next_cursor":"c2"}`),
		json200(`{"responseCode":0,"content":[{"id":"b"}]}`),
	)
	c := client(t, testConstants(s.URL))
	loose := &Operation{
		ID: "things.list", Method: "get", Path: "/v1/things", Response: "json", Retry: "safe",
		Fields: []Param{{Wire: "after", In: "query"}},
		Page:   &PageSpec{Items: []any{}, Step: PageStep{Kind: "cursor", Param: &Slot{In: "query", Name: "after"}, Next: []any{}}},
	}
	var ids []string
	for item, err := range Paginate[map[string]any](context.Background(), c, loose, Input{}).All() {
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, item["id"].(string))
	}
	if strings.Join(ids, ",") != "a,b" || len(s.Requests()) != 2 || !strings.Contains(s.Requests()[1].RawQuery, "after=c2") {
		t.Fatalf("walked %v over %d requests", ids, len(s.Requests()))
	}
}

// has_more: true with no id on the last item cannot be continued: the walk fails after the page's own items.
func TestAfterIDWithoutAnIDFails(t *testing.T) {
	s := server(t, json200(`{"has_more":true,"data":[{"subject":"s1"}]}`))
	c := client(t, testConstants(s.URL))
	op := &Operation{
		ID: "emails.list", Method: "get", Path: "/v1/emails", Response: "json", Retry: "safe",
		Fields: []Param{{Wire: "after", In: "query"}},
		Page:   &PageSpec{Items: []any{"data"}, Step: PageStep{Kind: "afterId", Param: &Slot{In: "query", Name: "after"}, ID: []any{"data", "id"}, HasMore: []any{"has_more"}}},
	}
	var seen int
	var failure error
	for _, err := range Paginate[map[string]any](context.Background(), c, op, Input{}).All() {
		if err != nil {
			failure = err
			break
		}
		seen++
	}
	if seen != 1 || failure == nil || !IsDecodeError(failure) || len(s.Requests()) != 1 {
		t.Fatalf("seen %d, err %v, requests %d", seen, failure, len(s.Requests()))
	}
}

// A cookie parameter is encoded as encodeURIComponent encodes it, as in TypeScript, Python and the HTTP oracle.
func TestCookieValueEncodedLikeEncodeURIComponent(t *testing.T) {
	s := server(t, json200(`{}`))
	c := client(t, testConstants(s.URL))
	op := &Operation{ID: "orders.create", Method: "get", Path: "/v1/orders", Response: "json", Retry: "safe", Fields: []Param{{Wire: "session_id", In: "cookie"}}}
	if err := c.Call(context.Background(), op, Input{Cookie: map[string]any{"session_id": "session 1!é"}}, nil); err != nil {
		t.Fatal(err)
	}
	if got := s.Requests()[0].Header.Get("Cookie"); got != "session_id=session%201!%C3%A9" {
		t.Fatalf("cookie %q", got)
	}
}

func TestLogicalErrorOnDeclaredSuccessFieldFalse(t *testing.T) {
	s := server(t, json200(`{"ok":true}`), status(200, `{"ok":false,"error":"channel_not_found"}`, "X-Request-Id", "req_l"), json200(`{"ok":false}`))
	c := client(t, testConstants(s.URL))
	send := &Operation{ID: "chat.post", Method: "post", Path: "/v1/chat.post", Response: "json", Retry: "never", LogicalError: "ok"}
	var out map[string]any
	if err := c.Call(context.Background(), send, Input{}, &out); err != nil || out["ok"] != true {
		t.Fatalf("ok:true: %v %v", out, err)
	}
	err := c.Call(context.Background(), send, Input{}, &out)
	var apiErr *APIError
	if !IsLogicalError(err) || !errors.As(err, &apiErr) || apiErr.Code != "channel_not_found" || apiErr.StatusCode != 200 || apiErr.RequestID != "req_l" {
		t.Fatalf("ok:false: expected a logical error, got %v", err)
	}
	plain := &Operation{ID: "chat.plain", Method: "post", Path: "/v1/plain", Response: "json", Retry: "never"}
	if err := c.Call(context.Background(), plain, Input{}, &out); err != nil || out["ok"] != false {
		t.Fatalf("without the field the body is a value: %v %v", out, err)
	}
}
