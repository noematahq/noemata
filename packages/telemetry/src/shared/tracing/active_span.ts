import { type Attributes, isSpanContextValid, trace } from '@opentelemetry/api';

/**
 * Set attributes on the currently active span, if one is recording.
 * A no-op when there is no active span (telemetry disabled / sampled
 * out), so callers can enrich spans without guarding.
 */
export function addSpanAttributes(attributes: Attributes): void {
  trace.getActiveSpan()?.setAttributes(attributes);
}

/**
 * The active span's ids, for stamping a record with the span it was produced
 * under; `null` when no span is active or its context is invalid (a
 * non-recording placeholder), so an all-zero id never reaches a record.
 */
export function activeSpanIds(): { traceId: string; spanId: string } | null {
  const spanContext = trace.getActiveSpan()?.spanContext();
  if (spanContext === undefined || !isSpanContextValid(spanContext)) {
    return null;
  }
  return { traceId: spanContext.traceId, spanId: spanContext.spanId };
}
