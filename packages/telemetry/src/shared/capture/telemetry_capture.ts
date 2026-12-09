import { SpanStatusCode, type Attributes } from '@opentelemetry/api';
import { SeverityNumber, type LogAttributes } from '@opentelemetry/api-logs';
import { hrTimeToMilliseconds } from '@opentelemetry/core';
import type { ReadableSpan, SpanProcessor } from '@opentelemetry/sdk-trace-base';
import type { LogRecordProcessor, SdkLogRecord } from '@opentelemetry/sdk-logs';

/** Finished spans retained; oldest evicted first. */
export const CAPTURE_SPAN_CAPACITY = 2_000;

/** Log records retained; oldest evicted first. */
const CAPTURE_LOG_CAPACITY = 1_000;

/**
 * Domain read model of a finished span. Consumers (the debug panel) read
 * these instead of the OTel SDK's `ReadableSpan`, so scope/status/hrTime
 * parsing lives here once and app code takes no OTel SDK dependency —
 * the same boundary `Logger` draws around pino. Attributes stay a raw
 * bag because semconv keys ARE the domain vocabulary.
 */
export interface CapturedSpan {
  spanId: string;
  traceId: string;
  name: string;
  /** Instrumentation scope name (e.g. `@noemata/clickhouse`). */
  scope: string;
  /** Epoch milliseconds. */
  startMs: number;
  /** Epoch milliseconds. */
  endMs: number;
  /** The span ended with an ERROR status. */
  error: boolean;
  attributes: Attributes;
}

/** Domain read model of an emitted log record. */
export interface CapturedLog {
  /** Epoch milliseconds. */
  timeMs: number;
  /** Severity ERROR or above. */
  error: boolean;
  body: string | undefined;
  /** The record's event name, such as `noemata.db.plan_demand`; `undefined` for a record without one. */
  eventName: string | undefined;
  attributes: LogAttributes;
  /** Owning span, when the record was emitted inside an active span context. */
  spanId: string | undefined;
}

/**
 * Bounded in-memory retention of finished spans and log records, as
 * platform-neutral domain records. In the browser it is always-on —
 * wired into the tracer/logger providers by `initBrowserTelemetry`
 * regardless of export configuration, so local diagnostic surfaces (the
 * debug panel's waterfall) have data the moment they open. On the
 * server, a headless frame run attaches an instance of its own for the
 * duration of the render (`registerTelemetryCapture`) to return the same
 * structure from `runFrame`. Nothing here ever leaves the process.
 */
export class TelemetryCapture {
  private readonly spans = new BoundedBuffer<CapturedSpan>(CAPTURE_SPAN_CAPACITY);
  private readonly logs = new BoundedBuffer<CapturedLog>(CAPTURE_LOG_CAPACITY);
  private readonly listeners = new Set<() => void>();
  private notifyScheduled = false;

  /** Retains every finished span. Register on the tracer provider. */
  readonly spanProcessor: SpanProcessor = {
    onStart: () => {},
    onEnd: (span) => {
      this.spans.push(toCapturedSpan(span));
      this.scheduleNotify();
    },
    forceFlush: () => Promise.resolve(),
    shutdown: () => Promise.resolve(),
  };

  /** Retains every emitted log record. Register on the logger provider. */
  readonly logRecordProcessor: LogRecordProcessor = {
    onEmit: (record) => {
      this.logs.push(toCapturedLog(record));
      this.scheduleNotify();
    },
    forceFlush: () => Promise.resolve(),
    shutdown: () => Promise.resolve(),
  };

  /**
   * Oldest-first. The returned array is stable across reads until the
   * next mutation, so consumers can use reference equality as a change
   * signal.
   */
  getSpans(): readonly CapturedSpan[] {
    return this.spans.read();
  }

  /** Oldest-first; same reference-stability contract as {@link getSpans}. */
  getLogs(): readonly CapturedLog[] {
    return this.logs.read();
  }

  /**
   * Drop all retained spans and logs, and notify. A server-side headless run
   * (`runFrame`) calls it to isolate one run's telemetry from the next without
   * a fragile time-window filter. In the browser the debug panel's Clear action
   * calls it, and that call is what bounds the trace the panel shows: the buffer
   * accumulates across renders until it arrives.
   */
  clear(): void {
    this.spans.clear();
    this.logs.clear();
    this.scheduleNotify();
  }

  /**
   * Notify on retained-content changes. Notifications are coalesced per
   * microtask — a render cycle ending dozens of spans produces one
   * callback, after which `getSpans`/`getLogs` reflect all of them.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private scheduleNotify(): void {
    if (this.notifyScheduled) {
      return;
    }
    this.notifyScheduled = true;
    queueMicrotask(() => {
      this.notifyScheduled = false;
      for (const listener of this.listeners) {
        listener();
      }
    });
  }
}

/**
 * Fixed-capacity ring with O(1) push/evict. `read()` materializes the
 * oldest-first view lazily and caches it until the next push, so a burst
 * of N pushes costs one copy per read, not N copies.
 */
class BoundedBuffer<T> {
  private items: T[] = [];
  private head = 0;
  private snapshot: readonly T[] | null = [];
  private readonly capacity: number;

  constructor(capacity: number) {
    this.capacity = capacity;
  }

  push(item: T): void {
    if (this.items.length < this.capacity) {
      this.items.push(item);
    } else {
      this.items[this.head] = item;
      this.head = (this.head + 1) % this.capacity;
    }
    this.snapshot = null;
  }

  clear(): void {
    this.items = [];
    this.head = 0;
    this.snapshot = [];
  }

  read(): readonly T[] {
    this.snapshot ??=
      this.head === 0
        ? [...this.items]
        : [...this.items.slice(this.head), ...this.items.slice(0, this.head)];
    return this.snapshot;
  }
}

function toCapturedSpan(span: ReadableSpan): CapturedSpan {
  const context = span.spanContext();
  return {
    spanId: context.spanId,
    traceId: context.traceId,
    name: span.name,
    scope: span.instrumentationScope.name,
    startMs: hrTimeToMilliseconds(span.startTime),
    endMs: hrTimeToMilliseconds(span.endTime),
    error: span.status.code === SpanStatusCode.ERROR,
    attributes: span.attributes,
  };
}

function toCapturedLog(record: SdkLogRecord): CapturedLog {
  return {
    timeMs: hrTimeToMilliseconds(record.hrTime),
    error: (record.severityNumber ?? 0) >= SeverityNumber.ERROR,
    body: typeof record.body === 'string' ? record.body : undefined,
    eventName: record.eventName,
    attributes: record.attributes,
    spanId: record.spanContext?.spanId,
  };
}
