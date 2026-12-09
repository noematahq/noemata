import { type Context, context, createContextKey } from '@opentelemetry/api';
import type { LogRecordProcessor, SdkLogRecord } from '@opentelemetry/sdk-logs';
import { ATTR_NOEMATA_RUN_ID } from '../semconv.ts';

const RUN_ID_KEY = createContextKey('noemata.run.id');

/**
 * Run everything `fn` does — synchronously and across every async boundary the
 * active context manager propagates — under `runId`, so each span and log
 * record it produces is stamped with {@link ATTR_NOEMATA_RUN_ID}.
 *
 * Deliberately a context of its own rather than a field on
 * `NodeTelemetryContext`: the run owns work that has no engine node behind it
 * (param sampling, view compilation, schema inference), and that work belongs to
 * the run's trace just as much as the queries a block issued.
 */
export function withRunTelemetryContext<T>(runId: string, fn: () => T): T {
  return context.with(context.active().setValue(RUN_ID_KEY, runId), fn);
}

/** The run id in `ctx` (the active context by default), when one is set. */
export function activeRunTelemetryContext(ctx: Context = context.active()): string | undefined {
  const value = ctx.getValue(RUN_ID_KEY);
  return typeof value === 'string' ? value : undefined;
}

/**
 * Stamps {@link ATTR_NOEMATA_RUN_ID} onto every log record emitted under a
 * {@link withRunTelemetryContext} scope. Logs are their own SDK pipeline, so
 * the span processor that does the same job for spans never sees them.
 */
export class RunContextLogRecordProcessor implements LogRecordProcessor {
  onEmit(logRecord: SdkLogRecord, ctx?: Context): void {
    // `ctx` is empty when the logger was obtained with `include_trace_context:
    // false`, so fall back to the active context rather than dropping the id.
    const runId = activeRunTelemetryContext(ctx ?? context.active());
    if (runId !== undefined) {
      logRecord.setAttribute(ATTR_NOEMATA_RUN_ID, runId);
    }
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}
