import { context, propagation } from '@opentelemetry/api';

/**
 * Inject the active OpenTelemetry trace context into a header carrier as W3C
 * `traceparent` (and `tracestate`), so a downstream service continues the
 * same trace rather than starting a fresh one.
 *
 * This is what links Noemata's spans to ClickHouse's: ClickHouse reads
 * `traceparent` from its HTTP interface and records its server-side query
 * spans (planning, distributed steps, …) under the propagated context, with
 * the calling span as their parent.
 *
 * Uses the globally-configured propagator — the W3C trace-context propagator
 * the SDK installs by default. A no-op when no span is active (telemetry
 * disabled or sampled out) or no propagator is registered: the carrier is
 * returned unchanged, so callers can spread it unconditionally.
 */
export function injectTraceContext(carrier: Record<string, string> = {}): Record<string, string> {
  propagation.inject(context.active(), carrier);
  return carrier;
}
