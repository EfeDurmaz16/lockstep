package otel

import (
	"context"
	"errors"
	"log/slog"
	"testing"

	"go.opentelemetry.io/otel/trace/noop"
)

// runtimeTracer is the runtime's Tracer interface, spelled here so this
// module needs no import of the runtime.
type runtimeTracer interface {
	StartSpan(ctx context.Context, name string, attrs []slog.Attr) (context.Context, func(status int, err error))
}

var _ runtimeTracer = (*Tracer)(nil)

func TestStartSpanEnds(t *testing.T) {
	tracer := NewTracer(noop.NewTracerProvider().Tracer("test"))
	ctx, end := tracer.StartSpan(context.Background(), "harbor items.get", []slog.Attr{slog.String("url.template", "/v1/items/{id}")})
	if ctx == nil {
		t.Fatal("no context")
	}
	end(503, errors.New("server error"))
	end2 := func() { _, done := tracer.StartSpan(ctx, "harbor items.list", nil); done(200, nil) }
	end2()
}
