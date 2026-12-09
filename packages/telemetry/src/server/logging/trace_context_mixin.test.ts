import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { context, trace, type Span } from '@opentelemetry/api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { traceContextMixin } from './server_logger_provider.ts';

/**
 * A span with a chosen context. Stubbed rather than started from a real tracer
 * because an unconfigured tracer returns a non-recording span whose context is
 * all zeros — which is the *invalid* case below, not the valid one.
 */
function spanWith(spanContext: { traceId: string; spanId: string; traceFlags: number }): Span {
  return { spanContext: () => spanContext } as unknown as Span;
}

const VALID = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), traceFlags: 1 };
const ALL_ZERO = { traceId: '0'.repeat(32), spanId: '0'.repeat(16), traceFlags: 0 };

describe('trace context on server log records', () => {
  // The API's default context manager does not propagate, so without this
  // `context.with` would be a no-op and every case below would look empty.
  const contextManager = new AsyncLocalStorageContextManager();

  beforeAll(() => context.setGlobalContextManager(contextManager.enable()));
  afterAll(() => {
    contextManager.disable();
    context.disable();
  });

  const stamp = (span: Span) =>
    context.with(trace.setSpan(context.active(), span), traceContextMixin);

  it('adds nothing when no span is active', () => {
    expect(traceContextMixin()).toEqual({});
  });

  // The field names match what `@opentelemetry/instrumentation-pino` injects,
  // so anything consuming these records sees the same shape whichever produced
  // them.
  it('stamps the active span using the OpenTelemetry field names', () => {
    expect(stamp(spanWith(VALID))).toEqual({
      trace_id: VALID.traceId,
      span_id: VALID.spanId,
      trace_flags: '01',
    });
  });

  // W3C trace-context: `trace-flags = 2HEXDIGLC`. Every value of the 8-bit
  // field renders as exactly two lowercase hex digits — including those above
  // `0f`, where a naive `'0' + toString(16)` would produce three.
  it('renders every flag byte as two lowercase hex digits', () => {
    const rendered = [0x00, 0x01, 0x03, 0x10, 0xff].map(
      (traceFlags) => stamp(spanWith({ ...VALID, traceFlags })).trace_flags,
    );

    expect(rendered).toEqual(['00', '01', '03', '10', 'ff']);
  });

  // What a non-recording or unconfigured tracer hands back; stamping it would
  // attach ids that resolve to no trace at all.
  it('ignores an all-zero span context', () => {
    expect(stamp(spanWith(ALL_ZERO))).toEqual({});
  });
});
