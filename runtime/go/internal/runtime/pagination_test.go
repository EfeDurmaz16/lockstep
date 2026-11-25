package runtime

import (
	"net/url"
	"testing"
)

func decoded(t *testing.T, text string) any {
	t.Helper()
	var v any
	if err := DecodeJSON([]byte(text), &v); err != nil {
		t.Fatal(err)
	}
	return v
}

func TestPageItems(t *testing.T) {
	cases := []struct {
		body, path string
		want       int
	}{
		{`[1,2,3]`, "", 3},
		{`{"data":[1,2]}`, "", 2},
		{`{"customers":[1],"errors":[]}`, "", 1},
		{`{"a":[1],"b":[2]}`, "", 0},
		{`{"result":{"rows":[1,2,3,4]}}`, "$.result.rows", 4},
		{`{"result":{"rows":5}}`, "result.rows", 0},
	}
	for _, tc := range cases {
		if got := len(pageItems(decoded(t, tc.body), tc.path)); got != tc.want {
			t.Errorf("pageItems(%s, %q) = %d items, want %d", tc.body, tc.path, got, tc.want)
		}
	}
}

func TestPageCursor(t *testing.T) {
	cases := []struct {
		body, path, want string
	}{
		{`{"next_cursor":"c2"}`, "", "c2"},
		{`{"meta":{"pagination":{"next":"c3"}}}`, "", "c3"},
		{`{"pagination":{"endCursor":7}}`, "", "7"},
		{`{"page":{"after":"c4"}}`, "page.after", "c4"},
		{`{"next_cursor":null}`, "", ""},
	}
	for _, tc := range cases {
		if got := pageCursor(decoded(t, tc.body), tc.path); got != tc.want {
			t.Errorf("pageCursor(%s) = %q, want %q", tc.body, got, tc.want)
		}
	}
}

func TestNextPageURLByStyle(t *testing.T) {
	current, _ := url.Parse("http://h/v1/items?limit=2&status=open")
	cursor := nextPageURL(decoded(t, `{"data":[1,2],"next_cursor":"c2"}`), current, pageSpec{style: "cursor", param: "after"})
	if cursor == nil || cursor.Query().Get("after") != "c2" || cursor.Query().Get("status") != "open" {
		t.Fatalf("cursor next = %v", cursor)
	}
	page := nextPageURL(decoded(t, `{"data":[1,2]}`), current, pageSpec{style: "page", param: "page"})
	if page == nil || page.Query().Get("page") != "2" {
		t.Fatalf("page next = %v", page)
	}
	offset := nextPageURL(decoded(t, `{"data":[1,2]}`), current, pageSpec{style: "offset", param: "offset"})
	if offset == nil || offset.Query().Get("offset") != "2" {
		t.Fatalf("offset next = %v", offset)
	}
	link := nextPageURL(decoded(t, `{"data":[1],"next":"/v1/items?page=9"}`), current, pageSpec{style: "page", param: "page"})
	if link == nil || link.String() != "http://h/v1/items?page=9" {
		t.Fatalf("next link = %v", link)
	}
	if got := nextPageURL(decoded(t, `{"data":[1]}`), current, pageSpec{style: "cursor", param: "after"}); got != nil {
		t.Fatalf("cursor style without a cursor = %v, want nil", got)
	}
}

func TestPageExhausted(t *testing.T) {
	current, _ := url.Parse("http://h/v1/items?limit=2")
	page := func(body string, spec pageSpec) bool {
		v := decoded(t, body)
		return pageExhausted(v, pageItems(v, spec.itemsPath), current, spec)
	}
	if !page(`{"data":[]}`, pageSpec{style: "page"}) {
		t.Error("an empty page must end the list")
	}
	if !page(`{"data":[1,2]}`, pageSpec{style: "cursor"}) {
		t.Error("a cursor page without a cursor must end the list")
	}
	if page(`{"data":[1,2],"next_cursor":"c"}`, pageSpec{style: "cursor"}) {
		t.Error("a cursor page with a cursor must continue")
	}
	if !page(`{"data":[1]}`, pageSpec{style: "offset"}) {
		t.Error("a short offset page must end the list")
	}
	if !page(`{"data":[1,2],"next":null}`, pageSpec{style: "offset"}) {
		t.Error("an offset page with next null must end the list")
	}
	if page(`{"data":[1,2]}`, pageSpec{style: "page"}) {
		t.Error("a full numbered page must continue")
	}
}
