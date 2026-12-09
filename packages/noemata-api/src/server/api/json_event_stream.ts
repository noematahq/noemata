import { PassThrough, type Readable } from 'node:stream';
import { formatServerSentEvent, OPENING_COMMENT } from '@noemata/api-client/server_sent_events.ts';
import type { FailureDTO } from '@noemata/specs/api/common/errors.ts';
import { onAbort } from '@noemata/std/abort.ts';
import { toResponseError } from './to_response_error.ts';

export interface JSONEventStreamOptions<TEvent> {
  /** Ends the stream when it aborts. Events written afterwards are dropped. */
  signal: AbortSignal;
  /** Produces the events. The stream ends when the promise settles. */
  run(write: (event: TEvent) => void): Promise<void>;
  /** Creates the terminal failure event when `run` rejects before `signal` aborts. */
  failed(error: unknown): TEvent;
}

/**
 * Returns a `text/event-stream` body containing events written by `run`.
 * Aborting `signal` ends the stream but does not stop `run`; pass `signal` to
 * the work when it must stop with the stream.
 */
export function createJSONEventStream<TEvent>(options: JSONEventStreamOptions<TEvent>): Readable {
  const { signal, run, failed } = options;
  const stream = new PassThrough();
  let closed = false;
  stream.write(OPENING_COMMENT);

  const write = (event: TEvent): void => {
    if (!closed) {
      stream.write(formatServerSentEvent(event));
    }
  };
  const end = (): void => {
    if (!closed) {
      closed = true;
      stream.end();
    }
  };

  const stopListening = onAbort(signal, end);
  if (signal.aborted) {
    return stream;
  }

  void (async () => {
    try {
      await run(write);
    } catch (error) {
      if (!signal.aborted) {
        write(failed(error));
      }
    } finally {
      stopListening();
      end();
    }
  })();

  return stream;
}

/**
 * The final `failed` event of an event stream: the code, HTTP status, and
 * message of the API error that `toResponseError` returns for `error`.
 */
export function failureEventOf(error: unknown): { failed: FailureDTO } {
  const failure = toResponseError(error);
  return {
    failed: { code: failure.code, status_code: failure.statusCode, message: failure.message },
  };
}
