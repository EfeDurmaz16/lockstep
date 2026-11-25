package runtime

import (
	"encoding/json"
	"errors"
	"testing"
)

func TestDecodeJSONKeepsDigitsAndRefusesTrailingData(t *testing.T) {
	var v any
	if err := DecodeJSON([]byte(`{"n": 9007199254740993}`), &v); err != nil {
		t.Fatal(err)
	}
	if got := v.(map[string]any)["n"]; got != json.Number("9007199254740993") {
		t.Fatalf("n = %#v, want the exact number", got)
	}
	var n int
	if err := DecodeJSON([]byte("2026-11-17T00:00:00Z step 1 ok"), &n); err == nil {
		t.Fatal("a text body that starts with a number decoded")
	}
	if err := DecodeJSON([]byte(`1 2`), &n); !errors.Is(err, errTrailingData) {
		t.Fatalf("trailing value: got %v", err)
	}
	if err := DecodeJSON([]byte("1 \n"), &n); err != nil || n != 1 {
		t.Fatalf("trailing space: %v %d", err, n)
	}
}

type customer struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func TestUnmarshalObjectKeepsUnknownMembers(t *testing.T) {
	var c customer
	known := map[string]struct{}{"id": {}, "name": {}}
	extra, err := UnmarshalObject([]byte(`{"id":"c1","name":"Ada","ID":"shadow","tier":"gold"}`), &c, known)
	if err != nil {
		t.Fatal(err)
	}
	if c.ID != "c1" || c.Name != "Ada" {
		t.Fatalf("typed fields: %+v", c)
	}
	if len(extra) != 2 || string(extra["tier"]) != `"gold"` || string(extra["ID"]) != `"shadow"` {
		t.Fatalf("extra = %v", extra)
	}
	out, err := MarshalObject(c, extra)
	if err != nil {
		t.Fatal(err)
	}
	var back map[string]string
	if err := json.Unmarshal(out, &back); err != nil || back["id"] != "c1" || back["tier"] != "gold" || back["ID"] != "shadow" {
		t.Fatalf("re-encode lost a member: %s %v", out, err)
	}
	if _, err := UnmarshalObject([]byte(`[1]`), &c, known); err == nil {
		t.Fatal("an array decoded into an object")
	}
	if extra, err := UnmarshalObject([]byte(`null`), &c, known); err != nil || extra != nil {
		t.Fatalf("null: %v %v", extra, err)
	}
}

func TestRawUnion(t *testing.T) {
	var u RawUnion
	if out, _ := u.Marshal(); string(out) != "null" {
		t.Fatalf("empty union marshals as %s", out)
	}
	data := []byte(`{"type":"card","last4":"4242"}`)
	if err := u.Unmarshal(data); err != nil {
		t.Fatal(err)
	}
	data[2] = 'X'
	if u.Discriminator("type") != "card" || u.Discriminator("missing") != "" {
		t.Fatalf("discriminator over %s", u.Raw())
	}
	if out, _ := u.Marshal(); string(out) != `{"type":"card","last4":"4242"}` {
		t.Fatalf("the union did not keep its own copy: %s", out)
	}
}

func TestNullableStates(t *testing.T) {
	type params struct {
		Phone Nullable[string] `json:"phone,omitzero"`
	}
	for _, tc := range []struct {
		in   params
		want string
	}{
		{params{}, `{}`},
		{params{Phone: Null[string]()}, `{"phone":null}`},
		{params{Phone: NullableOf("+1 555")}, `{"phone":"+1 555"}`},
	} {
		out, err := json.Marshal(tc.in)
		if err != nil || string(out) != tc.want {
			t.Errorf("marshal = %s %v, want %s", out, err, tc.want)
		}
	}
	var p params
	if err := json.Unmarshal([]byte(`{"phone":null}`), &p); err != nil || !p.Phone.IsNull() || p.Phone.IsZero() {
		t.Fatalf("null: %+v %v", p, err)
	}
	if err := json.Unmarshal([]byte(`{"phone":"x"}`), &p); err != nil {
		t.Fatal(err)
	}
	if v, ok := p.Phone.Get(); !ok || v != "x" {
		t.Fatalf("value: %q %v", v, ok)
	}
	if *Ptr(int64(20)) != 20 {
		t.Fatal("Ptr")
	}
}
