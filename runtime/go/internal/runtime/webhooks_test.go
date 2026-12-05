package runtime

import (
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The declared HMAC schemes a kit's lockstep.yaml can name (webhooks.signature): runtime/testdata/
// webhook-schemes.json holds the cases in the shape of the pure vectors (hmac-sha256 and hmac-sha512, a literal
// signature prefix such as v1=, the timestamp tolerance, repeated headers, templates naming a field twice).
// TypeScript and Python run the same file.

type schemeCase struct {
	ID    string `json:"id"`
	Input struct {
		Scheme          string                     `json:"scheme"`
		Secret          string                     `json:"secret"`
		Headers         map[string]json.RawMessage `json:"headers"`
		Body            string                     `json:"body"`
		NowS            int64                      `json:"nowS"`
		ToleranceS      int                        `json:"toleranceS"`
		SignatureHeader string                     `json:"signatureHeader"`
		TimestampHeader string                     `json:"timestampHeader"`
		Encoding        string                     `json:"encoding"`
		SignedContent   string                     `json:"signedContent"`
		Prefix          string                     `json:"prefix"`
	} `json:"input"`
	Expect struct {
		Valid  bool   `json:"valid"`
		Reason string `json:"reason"`
	} `json:"expect"`
}

func schemeCases(t *testing.T) []schemeCase {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "testdata", "webhook-schemes.json"))
	if err != nil {
		t.Fatal(err)
	}
	var cases []schemeCase
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	return cases
}

func schemeHeader(t *testing.T, raw map[string]json.RawMessage) http.Header {
	t.Helper()
	header := http.Header{}
	for name, value := range raw {
		var many []string
		if err := json.Unmarshal(value, &many); err != nil {
			var one string
			if err := json.Unmarshal(value, &one); err != nil {
				t.Fatal(err)
			}
			many = []string{one}
		}
		for _, item := range many {
			header.Add(name, item)
		}
	}
	return header
}

func TestWebhookSchemeCases(t *testing.T) {
	cases := schemeCases(t)
	if len(cases) < 25 {
		t.Fatalf("read %d scheme cases, expected at least 25", len(cases))
	}
	for _, c := range cases {
		t.Run(c.ID, func(t *testing.T) {
			in := c.Input
			scheme := HMACWebhook{Algorithm: in.Scheme, SignatureHeader: in.SignatureHeader, TimestampHeader: in.TimestampHeader, Encoding: in.Encoding, SignedContent: in.SignedContent, Prefix: in.Prefix}
			err := verifyHMACWebhook([]byte(in.Body), schemeHeader(t, in.Headers), in.Secret, scheme, time.Duration(in.ToleranceS)*time.Second, time.Unix(in.NowS, 0))
			if c.Expect.Valid {
				if err != nil {
					t.Fatalf("expected a valid delivery, got %v", err)
				}
				return
			}
			var webhookErr *WebhookError
			if !errors.As(err, &webhookErr) {
				t.Fatalf("expected a WebhookError %s, got %v", c.Expect.Reason, err)
			}
			if webhookErr.Reason != c.Expect.Reason {
				t.Fatalf("reason: expected %s, got %s", c.Expect.Reason, webhookErr.Reason)
			}
		})
	}
}

func TestWebhookUnknownAlgorithmIsRefused(t *testing.T) {
	for _, c := range schemeCases(t) {
		if c.ID != "unit/webhook-sha512-valid" {
			continue
		}
		in := c.Input
		scheme := HMACWebhook{Algorithm: "hmac-md5", SignatureHeader: in.SignatureHeader, TimestampHeader: in.TimestampHeader, SignedContent: in.SignedContent}
		err := verifyHMACWebhook([]byte(in.Body), schemeHeader(t, in.Headers), in.Secret, scheme, 0, time.Unix(in.NowS, 0))
		var webhookErr *WebhookError
		if !errors.As(err, &webhookErr) || webhookErr.Reason != "signature" {
			t.Fatalf("expected a signature rejection, got %v", err)
		}
		if strings.Contains(err.Error(), in.Secret) {
			t.Fatal("the error carries the secret")
		}
		return
	}
	t.Fatal("no sha512-valid case")
}
