package runtime

import (
	"bytes"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

// pureCase is one case of runtime/vectors/pure/<kind>.json.
type pureCase struct {
	ID     string          `json:"id"`
	Kind   string          `json:"kind"`
	Input  json.RawMessage `json:"input"`
	Expect json.RawMessage `json:"expect"`
}

// pureDir is the case directory: LOCKSTEP_PURE_VECTORS when the vectors
// runner sets it, else the repository's runtime/vectors/pure.
func pureDir(t *testing.T) string {
	if dir := os.Getenv("LOCKSTEP_PURE_VECTORS"); dir != "" {
		return dir
	}
	dir := filepath.Join("..", "..", "..", "vectors", "pure")
	if _, err := os.Stat(dir); err != nil {
		t.Skip("no pure vector cases here (LOCKSTEP_PURE_VECTORS is not set)")
	}
	return dir
}

func TestPureVectors(t *testing.T) {
	files, err := filepath.Glob(filepath.Join(pureDir(t), "*.json"))
	if err != nil || len(files) == 0 {
		t.Fatalf("no case files: %v", err)
	}
	count := 0
	for _, file := range files {
		data, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		var cases []pureCase
		if err := json.Unmarshal(data, &cases); err != nil {
			t.Fatalf("%s: %v", file, err)
		}
		for _, c := range cases {
			count++
			t.Run(c.ID, func(t *testing.T) {
				switch c.Kind {
				case "webhook":
					pureWebhook(t, c)
				case "redact":
					pureRedact(t, c)
				case "query":
					pureQuery(t, c)
				case "backoff":
					pureBackoff(t, c)
				case "path":
					purePath(t, c)
				default:
					t.Fatalf("unknown pure case kind %s", c.Kind)
				}
			})
		}
	}
	if count < 50 {
		t.Fatalf("read %d pure cases, expected at least 50", count)
	}
}

func decodeCase(t *testing.T, raw json.RawMessage, out any) {
	t.Helper()
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if err := dec.Decode(out); err != nil {
		t.Fatal(err)
	}
}

func headerOf(values map[string]string) http.Header {
	header := http.Header{}
	for name, value := range values {
		header.Set(name, value)
	}
	return header
}

func pureWebhook(t *testing.T, c pureCase) {
	var in struct {
		Scheme          string            `json:"scheme"`
		Secret          string            `json:"secret"`
		Headers         map[string]string `json:"headers"`
		Body            string            `json:"body"`
		NowS            int64             `json:"nowS"`
		ToleranceS      int               `json:"toleranceS"`
		SignatureHeader string            `json:"signatureHeader"`
		TimestampHeader string            `json:"timestampHeader"`
		Encoding        string            `json:"encoding"`
		SignedContent   string            `json:"signedContent"`
	}
	var want struct {
		Valid  bool   `json:"valid"`
		Reason string `json:"reason"`
	}
	decodeCase(t, c.Input, &in)
	decodeCase(t, c.Expect, &want)
	now := time.Unix(in.NowS, 0)
	tolerance := time.Duration(in.ToleranceS) * time.Second
	var err error
	switch in.Scheme {
	case "standard-webhooks":
		err = verifyStandardWebhook([]byte(in.Body), headerOf(in.Headers), in.Secret, tolerance, now)
	case "hmac-sha256":
		scheme := HMACWebhook{SignatureHeader: in.SignatureHeader, TimestampHeader: in.TimestampHeader, Encoding: in.Encoding, SignedContent: in.SignedContent}
		err = verifyHMACWebhook([]byte(in.Body), headerOf(in.Headers), in.Secret, scheme, tolerance, now)
	default:
		t.Fatalf("unknown scheme %s", in.Scheme)
	}
	if want.Valid {
		if err != nil {
			t.Fatalf("expected a valid delivery, got %v", err)
		}
		return
	}
	webhookErr, ok := err.(*WebhookError)
	if !ok {
		t.Fatalf("expected a WebhookError %s, got %v", want.Reason, err)
	}
	if webhookErr.Reason != want.Reason {
		t.Fatalf("reason: expected %s, got %s", want.Reason, webhookErr.Reason)
	}
}

func pureRedact(t *testing.T, c pureCase) {
	var in struct {
		Headers           map[string]string `json:"headers"`
		URL               string            `json:"url"`
		Body              any               `json:"body"`
		Message           string            `json:"message"`
		Secret            string            `json:"secret"`
		CredentialHeaders []string          `json:"credentialHeaders"`
	}
	var want struct {
		Redacted []string          `json:"redacted"`
		Kept     map[string]string `json:"kept"`
		Excludes []string          `json:"excludes"`
		Includes []string          `json:"includes"`
	}
	decodeCase(t, c.Input, &in)
	decodeCase(t, c.Expect, &want)
	r := newRedactor(KitConstants.Contract.Redact, in.CredentialHeaders, nil)
	var output string
	switch {
	case in.Headers != nil:
		out := r.redactHeaders(in.Headers)
		for _, name := range want.Redacted {
			if out[name] == in.Headers[name] {
				t.Fatalf("header %s was not redacted", name)
			}
		}
		for name, value := range want.Kept {
			if out[name] != value {
				t.Fatalf("header %s: expected %q kept, got %q", name, value, out[name])
			}
		}
		data, _ := json.Marshal(out)
		output = string(data)
	case in.URL != "":
		output = r.redactURL(in.URL)
		u, _ := http.NewRequest(http.MethodGet, output, nil)
		q := u.URL.Query()
		original, _ := http.NewRequest(http.MethodGet, in.URL, nil)
		for _, name := range want.Redacted {
			if q.Get(name) == original.URL.Query().Get(name) {
				t.Fatalf("query %s was not redacted", name)
			}
		}
		for name, value := range want.Kept {
			if q.Get(name) != value {
				t.Fatalf("query %s: expected %q kept, got %q", name, value, q.Get(name))
			}
		}
	case in.Body != nil:
		out := r.redactBody(in.Body)
		for _, path := range want.Redacted {
			if valueAt(out, dotted(path)) == valueAt(in.Body, dotted(path)) {
				t.Fatalf("body %s was not redacted", path)
			}
		}
		for path, value := range want.Kept {
			if valueAt(out, dotted(path)) != value {
				t.Fatalf("body %s: expected %q kept", path, value)
			}
		}
		data, _ := json.Marshal(out)
		output = string(data)
	default:
		output = redactSecrets(in.Message, []string{in.Secret})
	}
	for _, text := range want.Excludes {
		if strings.Contains(output, text) {
			t.Fatalf("output still holds %q: %s", text, output)
		}
	}
	for _, text := range want.Includes {
		if !strings.Contains(output, text) {
			t.Fatalf("output lost %q: %s", text, output)
		}
	}
}

func dotted(path string) []any {
	var out []any
	for _, part := range strings.Split(path, ".") {
		out = append(out, part)
	}
	return out
}

func pureQuery(t *testing.T, c pureCase) {
	var in struct {
		Params []struct {
			Name     string `json:"name"`
			Value    any    `json:"value"`
			Style    string `json:"style"`
			Explode  *bool  `json:"explode"`
			Nullable bool   `json:"nullable"`
		} `json:"params"`
	}
	var want struct {
		Pairs [][2]string `json:"pairs"`
	}
	decodeCase(t, c.Input, &in)
	decodeCase(t, c.Expect, &want)
	var pairs []pair
	for _, p := range in.Params {
		var err error
		pairs, err = serializeParam(pairs, queryParam{name: p.Name, value: p.Value, style: p.Style, explode: p.Explode, nullable: p.Nullable})
		if err != nil {
			t.Fatal(err)
		}
	}
	got := make([][2]string, len(pairs))
	for i, p := range pairs {
		got[i] = [2]string{p.name, p.value}
	}
	if len(want.Pairs) == 0 && len(got) == 0 {
		return
	}
	gotJSON, _ := json.Marshal(got)
	wantJSON, _ := json.Marshal(want.Pairs)
	if !bytes.Equal(gotJSON, wantJSON) {
		t.Fatalf("pairs: expected %s, got %s", wantJSON, gotJSON)
	}
}

func pureBackoff(t *testing.T, c pureCase) {
	var in struct {
		Attempt int               `json:"attempt"`
		Headers map[string]string `json:"headers"`
		NowMs   int64             `json:"nowMs"`
	}
	var want struct {
		MinMs float64 `json:"minMs"`
		MaxMs float64 `json:"maxMs"`
	}
	decodeCase(t, c.Input, &in)
	decodeCase(t, c.Expect, &want)
	now := time.Now()
	if in.NowMs > 0 {
		now = time.UnixMilli(in.NowMs)
	}
	for _, random := range []float64{0, 0.5, 0.999999} {
		got := float64(retryDelay(KitConstants.Contract.Retry, headerOf(in.Headers), in.Attempt, random, now)) / float64(time.Millisecond)
		if got < want.MinMs || got > want.MaxMs {
			t.Fatalf("random %v: delay %v ms outside [%v, %v]", random, got, want.MinMs, want.MaxMs)
		}
	}
}

var placeholder = regexp.MustCompile(`\{([^}]+)\}`)

func purePath(t *testing.T, c pureCase) {
	var in struct {
		Template string         `json:"template"`
		Values   map[string]any `json:"values"`
	}
	var want struct {
		Path  string `json:"path"`
		Error string `json:"error"`
	}
	decodeCase(t, c.Input, &in)
	decodeCase(t, c.Expect, &want)
	var fields []Param
	var values []any
	for _, match := range placeholder.FindAllStringSubmatch(in.Template, -1) {
		fields = append(fields, Param{Wire: match[1], In: "path"})
		values = append(values, in.Values[match[1]])
	}
	got, err := buildPath(in.Template, fields, values)
	if want.Error != "" {
		if err == nil {
			t.Fatalf("expected a %s error, built %s", want.Error, got)
		}
		return
	}
	if err != nil || got != want.Path {
		t.Fatalf("path: expected %s, got %s (%v)", want.Path, got, err)
	}
}
