package runtime

import (
	"context"
	"errors"
	"net/http"
	"testing"
)

// A typed stream that receives data that is not JSON yields that event as a
// typed per-event error (CurrentErr) holding the text, and goes on.
func TestATypedStreamYieldsANonJSONEventAsATypedEventError(t *testing.T) {
	sse := http.Header{"Content-Type": {"text/event-stream"}}
	s := server(t, ScriptedResponse{Status: 200, Header: sse, Body: "data: plain words\n\ndata: {\"type\":\"tick\",\"value\":1}\n\n"})
	c := client(t, testConstants(s.URL))
	op := &Operation{ID: "events.list", Method: "get", Path: "/v1/events", Response: "sse", Retry: "safe"}
	type tick struct {
		Type  string `json:"type"`
		Value int    `json:"value"`
	}
	stream, err := OpenStream[tick](context.Background(), c, op, Input{})
	if err != nil {
		t.Fatal(err)
	}
	defer stream.Close()
	if !stream.Next() {
		t.Fatalf("the non-JSON event was not yielded: %v", stream.Err())
	}
	var eventErr *APIError
	if !errors.As(stream.CurrentErr(), &eventErr) || eventErr.Kind != KindDecode || string(eventErr.Body) != "plain words" {
		t.Fatalf("current error %v", stream.CurrentErr())
	}
	if stream.Current() != (tick{}) {
		t.Fatalf("current %+v, want the zero event", stream.Current())
	}
	if !stream.Next() || stream.CurrentErr() != nil || stream.Current() != (tick{Type: "tick", Value: 1}) {
		t.Fatalf("second event %+v, %v, %v", stream.Current(), stream.CurrentErr(), stream.Err())
	}
	if stream.Next() || stream.Err() != nil {
		t.Fatalf("end: %v", stream.Err())
	}
}
