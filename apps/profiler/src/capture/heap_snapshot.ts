import type CDP from 'chrome-remote-interface';

export interface HeapSnapshotHandle {
  /** Take a heap snapshot and return the `.heapsnapshot` JSON content. */
  stop(): Promise<string>;
}

/**
 * Configure V8 to deliver a full heap snapshot over CDP. The snapshot
 * arrives in chunks via the `HeapProfiler.addHeapSnapshotChunk` event;
 * the handle's `stop()` resolves with the concatenated content.
 *
 * Heap snapshots are heavy and point-in-time — they capture retained
 * objects, not allocation history. View in Chrome DevTools Memory panel
 * or VS Code (Speedscope does not read this format).
 *
 * `stop()` is idempotent: subsequent calls return the same JSON
 * captured by the first call.
 */
export async function prepareHeapSnapshot(client: CDP.Client): Promise<HeapSnapshotHandle> {
  await client.HeapProfiler.enable();

  let result: Promise<string> | undefined;
  return {
    stop() {
      if (!result) {
        result = (async () => {
          const chunks: string[] = [];
          const unsubscribe = client.HeapProfiler.addHeapSnapshotChunk(({ chunk }) => {
            chunks.push(chunk);
          });
          try {
            await client.HeapProfiler.takeHeapSnapshot({ reportProgress: false });
            return chunks.join('');
          } finally {
            unsubscribe();
            await client.HeapProfiler.disable().catch(() => {});
          }
        })();
      }
      return result;
    },
  };
}
