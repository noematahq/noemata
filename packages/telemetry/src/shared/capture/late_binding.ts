import type { Context } from '@opentelemetry/api';
import type { LogRecordProcessor, SdkLogRecord } from '@opentelemetry/sdk-logs';
import type { ReadableSpan, Span, SpanProcessor } from '@opentelemetry/sdk-trace-base';
import type { TelemetryCapture } from './telemetry_capture.ts';

/**
 * A processor slot installed at init that code can attach to later.
 *
 * OTel providers take their processor list at construction, and the globals are
 * first-write-wins — so without a slot like this, a consumer that only knows it
 * wants telemetry *after* startup (a headless frame run wanting its own spans
 * back) has to register a competing provider and hope it wins. Instead, init
 * installs one of these and consumers {@link register} against it for as long
 * as they care, leaving the real pipeline untouched.
 *
 * This base holds the attach/detach half — the delegate set and the
 * flush/shutdown fan-out — since only what each pipeline fans a *signal* out to
 * differs.
 */
abstract class LateBindingProcessor<T extends { forceFlush(): Promise<void> }> {
  protected readonly delegates = new Set<T>();

  /** Attach `processor` until the returned function is called. */
  register(processor: T): () => void {
    this.delegates.add(processor);
    return () => {
      this.delegates.delete(processor);
    };
  }

  async forceFlush(): Promise<void> {
    await Promise.all([...this.delegates].map((delegate) => delegate.forceFlush()));
  }

  /**
   * Flushes the attached processors but does not shut them down: their
   * lifetimes belong to whoever registered them, which is shorter than the
   * provider's and may already be over.
   */
  async shutdown(): Promise<void> {
    await this.forceFlush();
  }
}

export class LateBindingSpanProcessor
  extends LateBindingProcessor<SpanProcessor>
  implements SpanProcessor
{
  onStart(span: Span, parentContext: Context): void {
    for (const delegate of this.delegates) {
      delegate.onStart(span, parentContext);
    }
  }

  onEnd(span: ReadableSpan): void {
    for (const delegate of this.delegates) {
      delegate.onEnd(span);
    }
  }
}

/** The {@link LateBindingSpanProcessor} equivalent for the log pipeline. */
class LateBindingLogRecordProcessor
  extends LateBindingProcessor<LogRecordProcessor>
  implements LogRecordProcessor
{
  onEmit(logRecord: SdkLogRecord, context?: Context): void {
    for (const delegate of this.delegates) {
      delegate.onEmit(logRecord, context);
    }
  }
}

/**
 * The slots `initServerTelemetry` installs in the providers it registers.
 * Process-wide because the providers are, but they own nothing: attaching and
 * detaching is entirely the consumer's business. (The browser has no need for
 * them — `initBrowserTelemetry` wires its always-on capture in directly.)
 */
export const lateBindingSpanProcessor = new LateBindingSpanProcessor();
export const lateBindingLogRecordProcessor = new LateBindingLogRecordProcessor();

let recording = false;

/**
 * Declare that the slots above are installed in registered providers — called
 * by telemetry init once, after the providers exist.
 */
export function markTelemetryRecording(): void {
  recording = true;
}

/**
 * Whether anything a consumer attaches will actually receive spans and log
 * records.
 *
 * `false` when telemetry init registered no providers at all (`enabled: false`,
 * or init never ran), in which case {@link registerTelemetryCapture} still
 * succeeds but the capture stays empty for the life of the process. A surface
 * that draws conclusions from an empty capture — "no queries ran", "nothing
 * failed" — has to check this first, or it will report a confident nothing.
 */
export function isTelemetryRecording(): boolean {
  return recording;
}

/**
 * Retain every span and log record emitted from now until the returned function
 * is called. Nothing is retained before or after, so a caller that brings its
 * own {@link TelemetryCapture} gets exactly its own window — no clearing, and no
 * dependence on being the only such caller in the process.
 */
export function registerTelemetryCapture(capture: TelemetryCapture): () => void {
  const detachSpans = lateBindingSpanProcessor.register(capture.spanProcessor);
  const detachLogs = lateBindingLogRecordProcessor.register(capture.logRecordProcessor);
  return () => {
    detachSpans();
    detachLogs();
  };
}
