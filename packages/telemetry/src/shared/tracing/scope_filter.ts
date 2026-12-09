import type { ReadableSpan, Span, SpanProcessor } from '@opentelemetry/sdk-trace-base';
import type { Context } from '@opentelemetry/api';

/**
 * Returns a processor that omits finished spans whose instrumentation scope
 * is in `scopes`. It passes every span's `onStart` call to `processor` so an
 * omitted span can still parent a span that `processor` retains.
 */
export function omittingScopes(
  processor: SpanProcessor,
  scopes: ReadonlySet<string>,
): SpanProcessor {
  return {
    onStart: (span: Span, parentContext: Context) => processor.onStart(span, parentContext),
    onEnd: (span: ReadableSpan) => {
      if (!scopes.has(span.instrumentationScope.name)) {
        processor.onEnd(span);
      }
    },
    forceFlush: () => processor.forceFlush(),
    shutdown: () => processor.shutdown(),
  };
}
