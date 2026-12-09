import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { context, propagation, trace, TraceFlags } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { injectTraceContext } from './inject_trace_context.ts';

// W3C trace-context spec example identifiers.
const TRACE_ID = '0af7651916cd43dd8448eb211c80319c';
const SPAN_ID = 'b7ad6b7169203331';

describe('injectTraceContext', () => {
  beforeEach(() => {
    // `injectTraceContext` reads `context.active()`, so a context manager must
    // be registered for `context.with` to take effect — the SDK does this in
    // production; the test wires the same async-hooks manager by hand.
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  });
  afterEach(() => {
    context.disable();
    propagation.disable();
  });

  it('returns the carrier unchanged when no span is active', () => {
    expect(injectTraceContext()).toEqual({});
  });

  it('writes a W3C traceparent for the active sampled span', () => {
    const ctx = trace.setSpanContext(context.active(), {
      traceId: TRACE_ID,
      spanId: SPAN_ID,
      traceFlags: TraceFlags.SAMPLED,
    });

    const carrier = context.with(ctx, () => injectTraceContext());

    // This is exactly what ClickHouse reads to continue the trace: the span
    // becomes the parent of ClickHouse's server-side query spans.
    expect(carrier.traceparent).toBe(`00-${TRACE_ID}-${SPAN_ID}-01`);
  });

  it('marks the traceparent unsampled when the span is not sampled', () => {
    const ctx = trace.setSpanContext(context.active(), {
      traceId: TRACE_ID,
      spanId: SPAN_ID,
      traceFlags: TraceFlags.NONE,
    });

    const carrier = context.with(ctx, () => injectTraceContext());

    expect(carrier.traceparent).toBe(`00-${TRACE_ID}-${SPAN_ID}-00`);
  });
});
