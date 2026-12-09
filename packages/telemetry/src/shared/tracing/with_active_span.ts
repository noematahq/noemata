import type { Context, Span, SpanOptions, Tracer } from '@opentelemetry/api';
import { SpanStatusCode, context, trace } from '@opentelemetry/api';
import { type Observable, isObservable } from 'rxjs';
import { isPromise } from '@noemata/std/is_promise.ts';
import { hasAbortCause } from '@noemata/std/abort.ts';
import { ATTR_NOEMATA_CANCELLED } from '../semconv.ts';
import { recordException } from './record_exception.ts';

interface WithActiveSpanOptions extends SpanOptions {
  /** Tracer to use. Defaults to `trace.getTracer(scope)`. */
  tracer?: Tracer;
  /**
   * Instrumentation scope name for the default tracer (and for the
   * exception log record). Use a package-qualified value such as
   * `@noemata/clickhouse`. Defaults to `noemata`.
   */
  scope?: string;
  /**
   * Errors the caller handles as an outcome, such as a lost compare-and-set
   * race. A matching error ends the span with its status unset and emits no
   * exception log; it still propagates, so an enclosing span that does not
   * expect it records it.
   */
  expectedError?: (error: unknown) => boolean;
}

export function withActiveSpan<T>(name: string, cb: (span: Span) => T): T;
export function withActiveSpan<T>(
  name: string,
  opts: WithActiveSpanOptions,
  cb: (span: Span) => T,
): T;
export function withActiveSpan<T>(
  name: string,
  opts: WithActiveSpanOptions,
  ctx: Context,
  cb: (span: Span) => T,
): T;

/**
 * Starts an active span in the given or currently active context,
 * unwraps returned promises and observables, and automatically
 * records exceptions (via Logs API) and sets the status on the span.
 *
 * Cancellation is not failure: an `AbortError` (thrown, rejected, or
 * errored through the observable) and an early unsubscribe both end the
 * span with the `noemata.cancelled` attribute instead of an ERROR
 * status, and emit no exception log. An error matching `expectedError`
 * also ends the span without a status or an exception log.
 */
export function withActiveSpan(
  ...args:
    | [string, (span: Span) => unknown]
    | [string, WithActiveSpanOptions, (span: Span) => unknown]
    | [string, WithActiveSpanOptions, Context, (span: Span) => unknown]
): unknown {
  const name: string = args[0];

  const opts: WithActiveSpanOptions = args.length === 2 ? {} : args[1];

  const ctx: Context = args.length === 4 ? args[2] : context.active();

  const cb: (span: Span) => unknown =
    args.length === 2 ? args[1] : args.length === 3 ? args[2] : args[3];

  const { tracer: tracerOpt, scope, expectedError, ...spanOptions } = opts;
  const failure: SpanFailure = {
    scope: scope ?? 'noemata',
    expected: expectedError ?? noErrorExpected,
  };
  const tracer = tracerOpt ?? trace.getTracer(failure.scope);

  return tracer.startActiveSpan(name, spanOptions, ctx, (span) => {
    try {
      const res = cb(span);

      if (isPromise(res)) {
        return handlePromise(span, res, failure);
      }

      if (isObservable(res)) {
        return handleObservable(span, ctx, res as Observable<unknown>, failure);
      }

      endSpanSafely(span, () => {
        span.setStatus({ code: SpanStatusCode.OK });
        span.end();
      });
      return res;
    } catch (error) {
      failSpan(span, error, failure);
      throw error;
    }
  });
}

function handleObservable<T>(
  span: Span,
  parentContext: Context,
  source$: Observable<T>,
  failure: SpanFailure,
): Observable<T> {
  const ctx = context.active();

  return new (source$.constructor as { new (subscribe: unknown): Observable<T> })(
    (subscriber: { next(value: T): void; error(err: unknown): void; complete(): void }) => {
      let sawValue = false;
      const subscription = context.with(ctx, () => {
        return source$.subscribe({
          next: (value) => {
            sawValue = true;
            context.with(parentContext, () => {
              subscriber.next(value);
            });
          },
          error: (error) => {
            context.with(parentContext, () => {
              failSpan(span, error, failure);
              subscriber.error(error);
            });
          },
          complete: () => {
            context.with(parentContext, () => {
              endSpanSafely(span, () => {
                span.setStatus({ code: SpanStatusCode.OK });
                span.end();
              });
              subscriber.complete();
            });
          },
        });
      });

      return () =>
        context.with(parentContext, () => {
          subscription.unsubscribe();
          // Unsubscribed before error/complete ended the span: the
          // consumer walked away. A subscription that already delivered a
          // value (e.g. `take(1)` over a replayed stream) did its job —
          // close as OK. One that never emitted was cancelled mid-flight
          // (superseded query, unmounted panel).
          endSpanSafely(span, () => {
            if (sawValue) {
              span.setStatus({ code: SpanStatusCode.OK });
            } else {
              span.setAttribute(ATTR_NOEMATA_CANCELLED, true);
            }
            span.end();
          });
        });
    },
  );
}

function handlePromise<T>(span: Span, promise: Promise<T>, failure: SpanFailure): Promise<T> {
  return promise
    .then((res) => {
      endSpanSafely(span, () => {
        span.setStatus({ code: SpanStatusCode.OK });
        span.end();
      });
      return res;
    })
    .catch((error) => {
      failSpan(span, error, failure);
      throw error;
    });
}

function noErrorExpected(): boolean {
  return false;
}

/** How a span reports a thrown error: the exception log's scope and the errors the caller expects. */
interface SpanFailure {
  scope: string;
  expected: (error: unknown) => boolean;
}

/**
 * Close a span for a failed unit of work. Aborts are cancellation, not
 * failure: the span gets the cancelled attribute (status left unset)
 * and no exception log, so superseded queries don't read as errors. An
 * expected error leaves the status unset and emits no exception log.
 */
function failSpan(span: Span, error: unknown, failure: SpanFailure): void {
  if (hasAbortCause(error)) {
    endSpanSafely(span, () => {
      span.setAttribute(ATTR_NOEMATA_CANCELLED, true);
      span.end();
    });
    return;
  }
  if (failure.expected(error)) {
    endSpanSafely(span, () => {
      span.end();
    });
    return;
  }
  recordException(error as Error, failure.scope);
  endSpanSafely(span, () => {
    span.setStatus({ code: SpanStatusCode.ERROR, message: (error as Error).message });
    span.end();
  });
}

function endSpanSafely(span: Span, cb: () => void): void {
  if (span.isRecording()) {
    cb();
  }
}
