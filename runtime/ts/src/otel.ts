// The opt-in tracing bridge (design cut C5): one span per call and one per attempt through a tracer the caller
// passes. The types are structural, so the runtime imports no OpenTelemetry package; an OTel Tracer fits them.

export interface SpanLike {
  setAttribute(key: string, value: string | number | boolean): unknown;
  recordException?(exception: unknown): unknown;
  end(): void;
}

export interface TracerLike {
  startSpan(name: string, options?: { attributes?: Record<string, string | number | boolean> }): SpanLike;
}

/** A span, or nothing when no tracer was passed. Never throws: a broken tracer must not fail a call. */
export function startSpan(tracer: TracerLike | undefined, name: string, attributes: Record<string, string | number | boolean>): SpanLike | undefined {
  if (!tracer) return undefined;
  try {
    return tracer.startSpan(name, { attributes });
  } catch {
    return undefined;
  }
}

export function endSpan(span: SpanLike | undefined, attributes: Record<string, string | number | boolean | undefined>, error?: unknown): void {
  if (!span) return;
  try {
    for (const [key, value] of Object.entries(attributes)) if (value !== undefined) span.setAttribute(key, value);
    if (error !== undefined) span.recordException?.(error);
    span.end();
  } catch {
    /* tracing is best effort */
  }
}
