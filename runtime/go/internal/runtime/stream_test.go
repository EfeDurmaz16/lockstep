package runtime

import (
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
)

type event struct {
	Delta string `json:"delta"`
}

func streamOf(text string) *Stream[event] {
	res := &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(text))}
	return newStream[event](&request{method: "POST", route: "/v1/responses"}, res)
}

func TestStreamEvents(t *testing.T) {
	s := streamOf(": comment\n\nevent: delta\ndata: {\"delta\":\"a\"}\n\ndata: {\"delta\":\r\ndata: \"b\"}\r\n\r\ndata: [DONE]\n\ndata: {\"delta\":\"never\"}\n\n")
	var got []string
	for s.Next() {
		got = append(got, s.Current().Delta)
	}
	if s.Err() != nil || strings.Join(got, ",") != "a,b" {
		t.Fatalf("events %v, err %v", got, s.Err())
	}
	if s.Close() != nil || s.Next() {
		t.Fatal("a closed stream must stay closed")
	}
}

func TestStreamLastEventWithoutBlankLine(t *testing.T) {
	s := streamOf("data: {\"delta\":\"tail\"}")
	if !s.Next() || s.Current().Delta != "tail" || s.Next() || s.Err() != nil {
		t.Fatalf("tail event: %+v %v", s.Current(), s.Err())
	}
}

func TestStreamErrorEvent(t *testing.T) {
	s := streamOf("data: {\"delta\":\"a\"}\n\nevent: error\ndata: {\"error\":{\"code\":\"overloaded\",\"message\":\"busy\"}}\n\n")
	if !s.Next() {
		t.Fatal(s.Err())
	}
	if s.Next() {
		t.Fatal("the error event was yielded")
	}
	var apiErr *APIError
	if !errors.As(s.Err(), &apiErr) || apiErr.Code != "overloaded" || apiErr.Message != "busy" || apiErr.Route != "/v1/responses" {
		t.Fatalf("err = %v", s.Err())
	}
}

func TestStreamDecodeError(t *testing.T) {
	s := streamOf("data: not json\n\n")
	var decodeErr *DecodeError
	if s.Next() || !errors.As(s.Err(), &decodeErr) {
		t.Fatalf("err = %v", s.Err())
	}
}
