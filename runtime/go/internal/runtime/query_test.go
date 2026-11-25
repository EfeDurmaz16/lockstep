package runtime

import (
	"encoding/json"
	"reflect"
	"testing"
)

func TestParamValues(t *testing.T) {
	cases := []struct {
		in   any
		want []string
	}{
		{"plain", []string{"plain"}},
		{int64(9007199254740993), []string{"9007199254740993"}},
		{json.Number("1.50"), []string{"1.50"}},
		{true, []string{"true"}},
		{[]string{"a", "b"}, []string{"a", "b"}},
		{[]any{"a", nil, 2}, []string{"a", "2"}},
		{map[string]int{"gt": 1}, []string{`{"gt":1}`}},
		{nil, nil},
		{(*string)(nil), nil},
	}
	for _, tc := range cases {
		if got := paramValues(tc.in); !reflect.DeepEqual(got, tc.want) {
			t.Errorf("paramValues(%#v) = %#v, want %#v", tc.in, got, tc.want)
		}
	}
	if got := formatFloat(0.1); got != "0.1" {
		t.Errorf("formatFloat(0.1) = %q", got)
	}
}
