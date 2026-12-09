import type { Readable } from 'node:stream';
import { describe, it, expect } from 'vitest';
import type { PathChangeSource } from '@noemata/cwd/file_layer/changes';
import { WatcherPool, type PooledWatcher } from '@noemata/deployment/watchers/watcher_pool.ts';
import { changeStreamSources, createChangeEventStream } from './change_event_stream.ts';
import { WorkspaceAnnouncements } from './workspace_announcements.ts';

/** A change source whose batches the test sends. */
class FakeSource implements PathChangeSource {
  private readonly listeners = new Set<(paths: readonly string[]) => void>();

  get subscribers(): number {
    return this.listeners.size;
  }

  subscribe(listener: (paths: readonly string[]) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(paths: string[]): void {
    this.listeners.forEach((listener) => listener(paths));
  }
}

class FakeWatcher implements PooledWatcher {
  disposes = 0;
  private readonly listeners = new Set<(paths: readonly string[]) => void>();
  private readonly startError: Error | undefined;

  constructor(startError?: Error) {
    this.startError = startError;
  }

  async start(): Promise<void> {
    if (this.startError) {
      throw this.startError;
    }
  }

  async dispose(): Promise<void> {
    this.disposes += 1;
  }

  subscribe(listener: (paths: readonly string[]) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(paths: string[]): void {
    this.listeners.forEach((listener) => listener(paths));
  }
}

/** The request's disconnect signal, and `close`, which disconnects the client. */
function fakeClient() {
  const disconnect = new AbortController();
  return { signal: disconnect.signal, close: () => disconnect.abort() };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const READY = 'data: {"ready":{"head":null}}\n\n';

/** The pooled watcher of `/ws` as a stream source; a started watcher is ready at once. */
const watcherOf = (pool: WatcherPool) => async () => ({
  ...(await pool.acquire('/ws')),
  ready: async () => {},
});

async function nextFrame(iterator: AsyncIterator<Buffer | string>): Promise<string> {
  const { value, done } = await iterator.next();
  return done ? '__DONE__' : value.toString();
}

describe('createChangeEventStream', () => {
  it('opens with a comment, streams change batches, and disposes on close', async () => {
    let watcher: FakeWatcher | undefined;
    const pool = new WatcherPool(() => {
      watcher = new FakeWatcher();
      return watcher;
    });
    const { signal, close } = fakeClient();

    const stream: Readable = createChangeEventStream(signal, {
      sources: [watcherOf(pool)],
      head: async () => null,
    });
    const iterator = stream[Symbol.asyncIterator]();

    expect(await nextFrame(iterator)).toBe(': connected\n\n');
    expect(await nextFrame(iterator)).toBe(READY);

    watcher!.emit(['@frames/x.frame.json']);
    expect(await nextFrame(iterator)).toBe(
      'data: {"changed":{"paths":["@frames/x.frame.json"]}}\n\n',
    );

    close();
    expect(await nextFrame(iterator)).toBe('__DONE__');
    expect(watcher!.disposes).toBe(1);
  });

  it('releases the watcher if the client disconnects before it is acquired', async () => {
    let watcher: FakeWatcher | undefined;
    const pool = new WatcherPool(() => {
      watcher = new FakeWatcher();
      return watcher;
    });
    const { signal, close } = fakeClient();

    createChangeEventStream(signal, { sources: [watcherOf(pool)], head: async () => null });
    close(); // disconnect before `pool.acquire` resolves
    await tick();

    expect(watcher!.disposes).toBe(1);
  });

  it('acquires no source when the client disconnected before the stream was created', async () => {
    let started = 0;
    const pool = new WatcherPool(() => {
      started++;
      return new FakeWatcher();
    });
    const { signal, close } = fakeClient();
    close();

    const stream = createChangeEventStream(signal, {
      sources: [watcherOf(pool)],
      head: async () => null,
    });
    const iterator = stream[Symbol.asyncIterator]();

    expect(await nextFrame(iterator)).toBe(': connected\n\n');
    expect(await nextFrame(iterator)).toBe('__DONE__');
    expect(started).toBe(0);
  });

  it('ends the stream cleanly when the watcher fails to start', async () => {
    const pool = new WatcherPool(() => new FakeWatcher(new Error('inotify limit')));
    const { signal } = fakeClient();

    const stream = createChangeEventStream(signal, {
      sources: [watcherOf(pool)],
      head: async () => null,
    });
    const iterator = stream[Symbol.asyncIterator]();

    // Opens, then ends gracefully (no throw / unhandled rejection) once the
    // acquire rejects.
    expect(await nextFrame(iterator)).toBe(': connected\n\n');
    expect(await nextFrame(iterator)).toBe('__DONE__');
  });

  it('streams the batches of every source and releases each on close', async () => {
    const watched = new FakeSource();
    const announced = new FakeSource();
    const released: string[] = [];
    const { signal, close } = fakeClient();

    const stream = createChangeEventStream(signal, {
      head: async () => null,
      sources: [
        async () => ({
          source: watched,
          release: () => released.push('watcher'),
          ready: async () => {},
        }),
        async () => ({
          source: announced,
          release: () => released.push('announcements'),
          ready: async () => {},
        }),
      ],
    });
    const iterator = stream[Symbol.asyncIterator]();
    expect(await nextFrame(iterator)).toBe(': connected\n\n');
    expect(await nextFrame(iterator)).toBe(READY);

    watched.emit(['@frames/x.frame.json']);
    expect(await nextFrame(iterator)).toBe(
      'data: {"changed":{"paths":["@frames/x.frame.json"]}}\n\n',
    );
    announced.emit(['@frames/y.frame.json']);
    expect(await nextFrame(iterator)).toBe(
      'data: {"changed":{"paths":["@frames/y.frame.json"]}}\n\n',
    );

    close();
    expect(await nextFrame(iterator)).toBe('__DONE__');
    expect({
      released: released.sort(),
      watched: watched.subscribers,
      announced: announced.subscribers,
    }).toEqual({
      released: ['announcements', 'watcher'],
      watched: 0,
      announced: 0,
    });
  });

  it('releases the sources it holds when another cannot be acquired', async () => {
    const announced = new FakeSource();
    const released: string[] = [];
    const { signal } = fakeClient();

    const stream = createChangeEventStream(signal, {
      head: async () => null,
      sources: [
        async () => ({
          source: announced,
          release: () => released.push('announcements'),
          ready: async () => {},
        }),
        async () => {
          await tick();
          throw new Error('inotify limit');
        },
      ],
    });
    const iterator = stream[Symbol.asyncIterator]();

    expect(await nextFrame(iterator)).toBe(': connected\n\n');
    expect(await nextFrame(iterator)).toBe('__DONE__');
    expect({ released, announced: announced.subscribers }).toEqual({
      released: ['announcements'],
      announced: 0,
    });
  });

  it('sends ready once every source is ready, and streams batches before it', async () => {
    const watched = new FakeSource();
    const announced = new FakeSource();
    const later = Promise.withResolvers<void>();
    const { signal, close } = fakeClient();

    const stream = createChangeEventStream(signal, {
      head: async () => null,
      sources: [
        async () => ({ source: watched, release: () => {}, ready: async () => {} }),
        async () => ({ source: announced, release: () => {}, ready: () => later.promise }),
      ],
    });
    const iterator = stream[Symbol.asyncIterator]();
    expect(await nextFrame(iterator)).toBe(': connected\n\n');

    await tick();
    watched.emit(['@frames/x.frame.json']);
    expect(await nextFrame(iterator)).toBe(
      'data: {"changed":{"paths":["@frames/x.frame.json"]}}\n\n',
    );
    later.resolve();
    expect(await nextFrame(iterator)).toBe(READY);

    close();
    expect(await nextFrame(iterator)).toBe('__DONE__');
  });

  it('names the head it reads after the sources are ready', async () => {
    const later = Promise.withResolvers<void>();
    const reads: string[] = [];
    const { signal, close } = fakeClient();

    const stream = createChangeEventStream(signal, {
      sources: [
        async () => ({ source: new FakeSource(), release: () => {}, ready: () => later.promise }),
      ],
      head: async () => {
        reads.push('head');
        return 'r2';
      },
    });
    const iterator = stream[Symbol.asyncIterator]();
    expect(await nextFrame(iterator)).toBe(': connected\n\n');
    await tick();
    expect(reads).toEqual([]);
    later.resolve();
    expect(await nextFrame(iterator)).toBe('data: {"ready":{"head":"r2"}}\n\n');

    close();
    expect(await nextFrame(iterator)).toBe('__DONE__');
  });

  it('ends the stream when the head cannot be read', async () => {
    const { signal } = fakeClient();
    const stream = createChangeEventStream(signal, {
      sources: [
        async () => ({ source: new FakeSource(), release: () => {}, ready: async () => {} }),
      ],
      head: async () => {
        throw new Error('the deployment is unreachable');
      },
    });
    const iterator = stream[Symbol.asyncIterator]();
    expect(await nextFrame(iterator)).toBe(': connected\n\n');
    expect(await nextFrame(iterator)).toBe('__DONE__');
  });
});

describe('changeStreamSources', () => {
  it('streams the announcements to the user of a draft in the file store, and starts no watcher', async () => {
    const announcements = new WorkspaceAnnouncements();
    const pool = new WatcherPool(() => {
      throw new Error('a store draft has no watcher');
    });
    const { signal, close } = fakeClient();
    const stream = createChangeEventStream(signal, {
      head: async () => null,
      sources: changeStreamSources({
        disk: null,
        watcherPool: pool,
        announcements: announcements.sourceFor('jane'),
      }),
    });
    const iterator = stream[Symbol.asyncIterator]();
    expect(await nextFrame(iterator)).toBe(': connected\n\n');
    expect(await nextFrame(iterator)).toBe(READY);

    announcements.announce(['@frames/theirs.frame.json'], { user: 'john' });
    announcements.announce(['@frames/mine.frame.json'], { user: 'jane' });
    expect(await nextFrame(iterator)).toBe(
      'data: {"changed":{"paths":["@frames/mine.frame.json"]}}\n\n',
    );
    announcements.announce(['@frames/published.frame.json'], 'everyone');
    expect(await nextFrame(iterator)).toBe(
      'data: {"changed":{"paths":["@frames/published.frame.json"]}}\n\n',
    );

    close();
    expect(await nextFrame(iterator)).toBe('__DONE__');
  });

  it('watches a disk draft next to the announcements', async () => {
    let watcher: FakeWatcher | undefined;
    const watched: string[] = [];
    const pool = new WatcherPool((root) => {
      watched.push(root);
      watcher = new FakeWatcher();
      return watcher;
    });
    const { signal, close } = fakeClient();
    const stream = createChangeEventStream(signal, {
      head: async () => null,
      sources: changeStreamSources({
        disk: '/ws',
        watcherPool: pool,
        announcements: new WorkspaceAnnouncements().sourceFor('jane'),
      }),
    });
    const iterator = stream[Symbol.asyncIterator]();
    expect(await nextFrame(iterator)).toBe(': connected\n\n');
    expect(await nextFrame(iterator)).toBe(READY);

    watcher!.emit(['@frames/x.frame.json']);
    expect(await nextFrame(iterator)).toBe(
      'data: {"changed":{"paths":["@frames/x.frame.json"]}}\n\n',
    );
    expect(watched).toEqual(['/ws']);

    close();
    expect(await nextFrame(iterator)).toBe('__DONE__');
    expect(watcher!.disposes).toBe(1);
  });
});
