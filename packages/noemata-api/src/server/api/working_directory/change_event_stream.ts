import { PassThrough, type Readable } from 'node:stream';
import type { PathChangeSource } from '@noemata/cwd/file_layer/changes';
import type { ChangeStreamEventDTO } from '@noemata/specs/api/working_directory/working_directory_specs.ts';
import { onAbort } from '@noemata/std/abort.ts';
import { formatServerSentEvent, OPENING_COMMENT } from '@noemata/api-client/server_sent_events.ts';
import type { WatcherPool } from '@noemata/deployment/watchers/watcher_pool.ts';

/** Quiet-period ping so proxies (and the client) keep the connection open. */
const HEARTBEAT_MS = 25_000;

/** A change source held for one stream, such as a pooled watcher; `release` returns it. */
export interface HeldChangeSource {
  source: PathChangeSource;
  release: () => void;
  /** Resolves when `source` is subscribed, so its subscribers receive every change made after that. */
  ready: (signal: AbortSignal) => Promise<void>;
}

export interface ChangeEventStreamOptions {
  /** Acquire the sources whose batches the stream sends. Each is released when the stream ends. */
  sources: readonly (() => Promise<HeldChangeSource>)[];
  /**
   * Reads the ID of the revision the instance serves, or `null` before the
   * first revision. The `ready` event contains this ID, and the browser pins
   * its deployment layer to it.
   */
  head: (signal: AbortSignal) => Promise<string | null>;
}

export interface ChangeStreamSourcesOptions {
  /** The root of a disk draft, or `null` for a draft in the file store. */
  disk: string | null;
  watcherPool: WatcherPool;
  /** The changes this server makes to the files in the file store that the requesting user reads. */
  announcements: PathChangeSource;
}

/**
 * Returns the sources of one change stream: the changes this server
 * announces, and the pooled watcher of a disk draft. No source reports a
 * change that another process makes to the file store. The browser polls for
 * those changes.
 */
export function changeStreamSources(
  options: ChangeStreamSourcesOptions,
): (() => Promise<HeldChangeSource>)[] {
  const { disk, watcherPool, announcements } = options;
  const sources: (() => Promise<HeldChangeSource>)[] = [
    async () => ({ source: announcements, release: () => {}, ready: async () => {} }),
  ];
  if (disk !== null) {
    sources.push(async () => ({ ...(await watcherPool.acquire(disk)), ready: async () => {} }));
  }
  return sources;
}

/**
 * Builds the `text/event-stream` body for `/internal/working_directory/changes`:
 * a `changed` event per batch of changed paths from any of the sources, plus
 * periodic heartbeats. Subscribes to every source and tears the subscriptions
 * down when `signal` aborts, which happens when the client disconnects. A
 * source that cannot be acquired ends the stream, and the client reconnects.
 *
 * Once every source is ready, the stream reads the head and sends one
 * `ready` event that contains the head (`ChangeStreamReadyDTO`). The stream
 * can miss a change made between the client's own listing and that event, so
 * the client lists again at that head on `ready`. A reconnected
 * stream sends `ready` again, and the client's new listing also includes the
 * changes made while it was disconnected. The stream ends when the head
 * cannot be read.
 */
export function createChangeEventStream(
  signal: AbortSignal,
  { sources, head }: ChangeEventStreamOptions,
): Readable {
  const stream = new PassThrough();
  let closed = false;
  let backpressured = false;

  const write = (frame: string): void => {
    // Drop frames while the socket is backpressured (or after close) so a
    // stalled client can't grow the buffer without bound. A dropped change is
    // re-derived from current state on the next delivered frame / on reconnect
    // — HMR is best-effort.
    if (closed || backpressured) {
      return;
    }
    if (!stream.write(frame)) {
      backpressured = true;
      stream.once('drain', () => {
        backpressured = false;
      });
    }
  };

  const send = (event: ChangeStreamEventDTO): void => write(formatServerSentEvent(event));

  write(OPENING_COMMENT);
  const heartbeat = setInterval(() => write(': ping\n\n'), HEARTBEAT_MS);

  const releases: (() => void)[] = [];
  // Ends the waits for the sources to be ready.
  const lifetime = new AbortController();
  const teardown = (): void => {
    if (closed) {
      return;
    }
    closed = true;
    clearInterval(heartbeat);
    lifetime.abort();
    releases.forEach((release) => release());
    stream.end();
  };
  // Attach before acquiring so a disconnect mid-acquire still tears down.
  onAbort(signal, teardown);
  // A client that disconnected before the stream was created acquires no source.
  if (signal.aborted) {
    return stream;
  }

  void Promise.all(
    sources.map(async (acquire) => {
      const { source, release, ready } = await acquire();
      if (closed) {
        release();
        return;
      }
      const unsubscribe = source.subscribe((paths) => send({ changed: { paths: [...paths] } }));
      releases.push(() => {
        unsubscribe();
        release();
      });
      await ready(lifetime.signal);
    }),
  )
    .then(async () => {
      send({ ready: { head: await head(lifetime.signal) } });
    })
    // `teardown` releases the sources acquired so far and ignores a later disconnect.
    .catch(teardown);

  return stream;
}
