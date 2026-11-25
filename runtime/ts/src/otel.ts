// The opt-in tracing bridge: a span per call and per attempt through a tracer the caller passes. The
// types are structural, so no OpenTelemetry package is imported. R.1 fixes the module and its types;
// stage C.1 opens the spans.

export interface SpanLike {
  setAttribute(key: string, value: string | number | boolean): unknown;
  recordException?(exception: unknown): unknown;
  end(): void;
}

export interface TracerLike {
  startSpan(name: string, options?: { attributes?: Record<string, string | number | boolean> }): SpanLike;
}
