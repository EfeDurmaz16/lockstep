package runtime

import (
	"net/url"
	"testing"
)

func TestEscapePathParam(t *testing.T) {
	cases := map[string]string{
		".":          "%2E",
		"..":         "%2E%2E",
		"...":        "...",
		"a/b":        "a%2Fb",
		"cus_1":      "cus_1",
		"a b?c#d":    "a%20b%3Fc%23d",
		"é":          "%C3%A9",
		"-_.!~*'()":  "-_.!~*'()",
		"100%":       "100%25",
		"a+b&c=d;e,": "a%2Bb%26c%3Dd%3Be%2C",
	}
	for in, want := range cases {
		got := escapePathParam(in)
		if got != want {
			t.Errorf("escapePathParam(%q) = %q, want %q", in, got, want)
		}
		if back, err := url.PathUnescape(got); err != nil || back != in {
			t.Errorf("escapePathParam(%q) does not round trip: %q %v", in, back, err)
		}
	}
}
