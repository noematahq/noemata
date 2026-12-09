import { type Span, type SpanOptions, trace } from '@opentelemetry/api';

interface StartSpanOptions extends SpanOptions {
  /** Instrumentation scope name for the tracer. Defaults to `noemata`. */
  scope?: string;
}

/**
 * Start a span without making it active and without a callback — the
 * caller owns its lifecycle (`span.end()`).
 *
 * Use this for spans whose duration isn't bounded by a single
 * synchronous/promise callback, e.g. a route transition (start on
 * navigate, end on resolve) or a reactive render (start on mount, end
 * when settled). Prefer {@link withActiveSpan} for everything else.
 */
export function startSpan(name: string, options?: StartSpanOptions): Span {
  const { scope, ...spanOptions } = options ?? {};
  return trace.getTracer(scope ?? 'noemata').startSpan(name, spanOptions);
}
