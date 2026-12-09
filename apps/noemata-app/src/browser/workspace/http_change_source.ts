import type { ChangeStreamEventDTO } from '@noemata/specs/api/working_directory/working_directory_specs.ts';
import { sleep } from '@noemata/std/abort.ts';
import { ensureError } from '@noemata/std/error.ts';
import type { Unsubscribe } from '@noemata/std-types/unsubscribe.ts';
import { METER_SCOPE_BROWSER, SpanStatusCode, startSpan, type Span } from '@noemata/telemetry';

/**
 * Matches the URL of the server's change stream. The browser's fetch
 * instrumentation leaves it untraced, because it ends a span only when the
 * response body ends, which for this stream is when the tab disconnects.
 * {@link HTTPChangeSource} traces each connection until its `ready` event
 * instead.
 */
export const CHANGE_STREAM_URL = /\/internal\/working_directory\/changes$/;

/** The wait before the first reconnect. It doubles with each reconnect, up to {@link MAX_RECONNECT_DELAY_MS}. */
const FIRST_RECONNECT_DELAY_MS = 1_000;
const MAX_RECONNECT_DELAY_MS = 30_000;

export interface HTTPChangeSourceOptions {
  /** Opens the server's change stream, which ends when `signal` aborts. */
  connect: (signal: AbortSignal) => Promise<AsyncIterable<ChangeStreamEventDTO>>;
  /** Receives each failure of the stream, before the source reconnects. */
  onError: (error: Error) => void;
}

/**
 * Notifies its subscribers of the events of the server's change stream, which
 * report that the server's layers may have changed. One stream is open while
 * there are subscribers, and it is aborted when the last subscriber
 * unsubscribes. When the stream ends or fails, the source opens it again
 * after a delay that doubles up to 30 seconds. The delay returns to 1 second
 * after a connection that stayed open for 30 seconds. A reconnected stream
 * sends `ready` again.
 *
 * Each connection is traced as a `workspace.change_stream.connect` span, from
 * the request until the `ready` event, when the stream has subscribed to the
 * server's changes and read the head.
 */
export class HTTPChangeSource {
  private readonly listeners = new Set<(event: ChangeStreamEventDTO) => void>();
  private readonly options: HTTPChangeSourceOptions;
  /** Aborts the open stream and its reconnects, or `null` while there are no subscribers. */
  private connection: AbortController | null = null;

  constructor(options: HTTPChangeSourceOptions) {
    this.options = options;
  }

  subscribe(listener: (event: ChangeStreamEventDTO) => void): Unsubscribe {
    this.listeners.add(listener);
    if (this.connection === null) {
      this.connection = new AbortController();
      void this.follow(this.connection.signal);
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.connection?.abort();
        this.connection = null;
      }
    };
  }

  private async follow(signal: AbortSignal): Promise<void> {
    let delay = FIRST_RECONNECT_DELAY_MS;
    while (!signal.aborted) {
      const openedAt = Date.now();
      await this.connectOnce(signal);
      if (signal.aborted) {
        return;
      }
      if (Date.now() - openedAt >= MAX_RECONNECT_DELAY_MS) {
        delay = FIRST_RECONNECT_DELAY_MS;
      }
      // An abort ends the wait, and the loop condition then ends the loop.
      await sleep(delay, signal).catch(() => {});
      delay = Math.min(delay * 2, MAX_RECONNECT_DELAY_MS);
    }
  }

  /** Reads one connection of the stream until it ends, fails, or `signal` aborts. */
  private async connectOnce(signal: AbortSignal): Promise<void> {
    let span: Span | null = startSpan('workspace.change_stream.connect', {
      scope: METER_SCOPE_BROWSER,
    });
    // Ends the span once: at `ready`, or when the connection ends, fails, or is
    // aborted before it. An abort is not a failure, so it sets no status.
    const endSpan = (outcome: 'ready' | 'aborted' | Error) => {
      if (span === null) {
        return;
      }
      if (outcome === 'ready') {
        span.setStatus({ code: SpanStatusCode.OK });
      } else if (outcome instanceof Error) {
        span.setStatus({ code: SpanStatusCode.ERROR, message: outcome.message });
      }
      span.end();
      span = null;
    };
    try {
      for await (const event of await this.options.connect(signal)) {
        if ('ready' in event) {
          endSpan('ready');
        }
        this.listeners.forEach((listener) => listener(event));
      }
      endSpan(new Error('The change stream ended before its ready event'));
    } catch (error) {
      if (signal.aborted) {
        endSpan('aborted');
        return;
      }
      endSpan(ensureError(error));
      this.options.onError(ensureError(error));
    }
  }
}
