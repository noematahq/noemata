import {
  defaultTextMapGetter,
  defaultTextMapSetter,
  ROOT_CONTEXT,
  trace,
  type Span,
} from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { withActiveSpan } from '../../shared/tracing/with_active_span.ts';

const TRACER_SCOPE = '@noemata/telemetry/command';

const propagator = new W3CTraceContextPropagator();

/**
 * Runs `fn` in a span named `name`, parented to the W3C context in
 * `TRACEPARENT` and `TRACESTATE`. Without a valid `TRACEPARENT`, the span
 * starts a new trace. During `fn`, both variables hold the span's context for
 * child processes.
 */
export async function runInEnvironmentTrace<T>(
  name: string,
  fn: (span: Span) => Promise<T>,
): Promise<T> {
  const env = process.env;
  const parent = propagator.extract(
    ROOT_CONTEXT,
    { traceparent: env.TRACEPARENT, tracestate: env.TRACESTATE },
    defaultTextMapGetter,
  );
  const inherited = { TRACEPARENT: env.TRACEPARENT, TRACESTATE: env.TRACESTATE };
  try {
    return await withActiveSpan(name, { scope: TRACER_SCOPE }, parent, (span) => {
      // Inject from the span itself: `context.active()` is the root context
      // when no context manager is registered.
      const carrier: { traceparent?: string; tracestate?: string } = {};
      propagator.inject(trace.setSpan(parent, span), carrier, defaultTextMapSetter);
      setEnvironmentTrace(carrier.traceparent, carrier.tracestate);
      return fn(span);
    });
  } finally {
    setEnvironmentTrace(inherited.TRACEPARENT, inherited.TRACESTATE);
  }
}

/**
 * Removes `TRACEPARENT` and `TRACESTATE` so child processes start new traces.
 */
export function clearEnvironmentTrace(): void {
  setEnvironmentTrace(undefined, undefined);
}

function setEnvironmentTrace(traceparent: string | undefined, tracestate: string | undefined) {
  for (const [variable, value] of [
    ['TRACEPARENT', traceparent],
    ['TRACESTATE', tracestate],
  ] as const) {
    if (value === undefined) {
      delete process.env[variable];
    } else {
      process.env[variable] = value;
    }
  }
}
