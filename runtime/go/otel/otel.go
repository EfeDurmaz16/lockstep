// Package otel bridges an OpenTelemetry tracer to the Lockstep Go runtime.
// It is a module of its own, so a kit's main module keeps no OpenTelemetry
// dependency; import it only when you trace:
//
//	client, err := sdk.NewClient(sdk.WithTracer(otel.NewTracer(otelTracer)))
//
// The runtime's Tracer names only standard library types, so this package
// does not import the runtime.
package otel

import (
	"context"
	"log/slog"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/trace"
)

// Tracer opens one client span per call through an OpenTelemetry tracer.
type Tracer struct {
	tracer trace.Tracer
}

// NewTracer adapts tracer to the runtime's WithTracer option.
func NewTracer(tracer trace.Tracer) *Tracer { return &Tracer{tracer: tracer} }

// StartSpan starts a client span named name with attrs. The returned
// function sets the response status, records a failure and ends the span.
// The error text is the runtime's safe message: credentials are already
// removed from it.
func (t *Tracer) StartSpan(ctx context.Context, name string, attrs []slog.Attr) (context.Context, func(status int, err error)) {
	kv := make([]attribute.KeyValue, 0, len(attrs))
	for _, attr := range attrs {
		kv = append(kv, attribute.String(attr.Key, attr.Value.String()))
	}
	ctx, span := t.tracer.Start(ctx, name, trace.WithSpanKind(trace.SpanKindClient), trace.WithAttributes(kv...))
	return ctx, func(status int, err error) {
		if status > 0 {
			span.SetAttributes(attribute.Int("http.response.status_code", status))
		}
		if err != nil {
			span.RecordError(err)
			span.SetStatus(codes.Error, err.Error())
		}
		span.End()
	}
}
