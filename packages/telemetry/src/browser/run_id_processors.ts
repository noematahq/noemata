import type { Context } from '@opentelemetry/api';
import type { LogRecordProcessor, SdkLogRecord } from '@opentelemetry/sdk-logs';
import type { Span, SpanProcessor } from '@opentelemetry/sdk-trace-base';
import { ATTR_NOEMATA_RUN_ID } from '../shared/semconv.ts';

/**
 * Returns the id of the CLI run currently driving the page, or `undefined` when
 * no run is. Read per span and log record because a reused screenshot browser
 * keeps one document across several runs.
 */
export type RunIdSource = () => string | undefined;

/** Stamps {@link ATTR_NOEMATA_RUN_ID} from a {@link RunIdSource} onto every span at start. */
export class RunIdSpanProcessor implements SpanProcessor {
  private readonly source: RunIdSource;

  constructor(source: RunIdSource) {
    this.source = source;
  }

  onStart(span: Span, _parentContext: Context): void {
    const runId = this.source();
    if (runId !== undefined) {
      span.setAttribute(ATTR_NOEMATA_RUN_ID, runId);
    }
  }

  onEnd(): void {}

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

/**
 * Stamps {@link ATTR_NOEMATA_RUN_ID} from a {@link RunIdSource} onto every log
 * record. Registered ahead of the exporting processors, which read the record
 * when they receive it.
 */
export class RunIdLogRecordProcessor implements LogRecordProcessor {
  private readonly source: RunIdSource;

  constructor(source: RunIdSource) {
    this.source = source;
  }

  onEmit(logRecord: SdkLogRecord): void {
    const runId = this.source();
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
