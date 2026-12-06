// The Go test of a fix plan, as text (design PR 10 section 4.8). A call test only: a presence test must discover
// methods at run time, which needs reflection over a client whose shape is not known in advance (cut X2). The file
// is its own package in its own folder, run with `go test ./...`; standard library only, no Lockstep import, no
// network beyond the httptest server it starts. The SDK is reached through its own base URL option.
import { commentLines, EXPECTED_MARKER, NOT_SENT_MARKER, type ExpectedRequest } from "./marker.js";

export interface GoCallData {
  title: string;
  header: readonly string[];
  /** The module path the test imports, aliased `sdk`. */
  importPath: string;
  /** Go source that builds the client from `server.URL`: `sdk.NewClient("test-token", sdk.WithBaseURL(server.URL))`. */
  construct: string;
  /** Go source of the one call on `client`. */
  call: string;
  /** The test function's name suffix: letters, digits and underscores. */
  name: string;
  expected: ExpectedRequest;
}

/** A Go string literal: JSON's escapes are Go's. */
function goString(text: string): string {
  return JSON.stringify(text);
}

function goStrings(list: readonly string[]): string {
  return `[]string{${list.map(goString).join(", ")}}`;
}

export function goCallTest(data: GoCallData): string {
  return `${commentLines("//", data.header)}
package lockstep

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sort"
	"strings"
	"sync"
	"testing"

	sdk ${goString(data.importPath)}
)

${commentLines("//", [data.title])}
func TestLockstep_${data.name}(t *testing.T) {
	type recorded struct {
		method, path string
		query, body  []string
	}
	expectedMethod := ${goString(data.expected.method)}
	expectedPath := ${goString(data.expected.path)}
	basePaths := ${goStrings(data.expected.basePaths)}
	expectedQuery := ${goStrings(data.expected.query)}
	expectedBody := ${goStrings(data.expected.body)}

	bodyKeys := func(raw []byte, contentType string) []string {
		keys := []string{}
		if strings.Contains(contentType, "json") {
			var value map[string]json.RawMessage
			if json.Unmarshal(raw, &value) == nil {
				for key := range value {
					keys = append(keys, key)
				}
			}
		} else if strings.Contains(contentType, "x-www-form-urlencoded") {
			if values, err := url.ParseQuery(string(raw)); err == nil {
				for key := range values {
					keys = append(keys, key)
				}
			}
		}
		sort.Strings(keys)
		return keys
	}
	has := func(list []string, name string) bool {
		for _, one := range list {
			if one == name {
				return true
			}
		}
		return false
	}
	matches := func(request recorded) bool {
		if strings.ToUpper(request.method) != expectedMethod {
			return false
		}
		pathOk := request.path == expectedPath
		for _, base := range basePaths {
			pathOk = pathOk || request.path == base+expectedPath
		}
		if !pathOk {
			return false
		}
		for _, name := range expectedQuery {
			if !has(request.query, name) {
				return false
			}
		}
		for _, name := range expectedBody {
			if !has(request.body, name) {
				return false
			}
		}
		return true
	}
	shown := func(request recorded) string {
		line := request.method + " " + request.path
		if len(request.query) > 0 {
			line += "?" + strings.Join(request.query, "&")
		}
		if len(request.body) > 0 {
			line += " body {" + strings.Join(request.body, ", ") + "}"
		}
		return line
	}

	var mu sync.Mutex
	var seen []recorded
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		query := []string{}
		for name := range r.URL.Query() {
			query = append(query, name)
		}
		sort.Strings(query)
		mu.Lock()
		seen = append(seen, recorded{r.Method, r.URL.Path, query, bodyKeys(raw, r.Header.Get("content-type"))})
		mu.Unlock()
		w.Header().Set("content-type", "application/json")
		_, _ = w.Write([]byte("{}"))
	}))
	defer server.Close()

	ctx := context.Background()
	_ = ctx
	client := ${data.construct}
	${data.call}

	mu.Lock()
	defer mu.Unlock()
	if len(seen) == 0 {
		t.Fatalf("${NOT_SENT_MARKER}: no request reached the loopback server")
	}
	hits := 0
	lines := []string{}
	for _, request := range seen {
		if matches(request) {
			hits++
		}
		lines = append(lines, shown(request))
	}
	if hits != 1 {
		t.Fatalf("${EXPECTED_MARKER}: expected one %s %s (query %v, body %v), sent %d; recorded: %s", expectedMethod, expectedPath, expectedQuery, expectedBody, hits, strings.Join(lines, "; "))
	}
}
`;
}
