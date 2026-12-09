import type CDP from 'chrome-remote-interface';

export interface HeapSamplingHandle {
  /** Stop sampling and return the `.heapprofile` JSON content. */
  stop(): Promise<string>;
}

const DEFAULT_SAMPLING_INTERVAL_BYTES = 32_768;

/**
 * Enable and start the V8 sampling heap profiler over CDP. The returned
 * handle's `stop()` returns the serialized sampling profile JSON
 * (Speedscope and Chrome DevTools both load this format).
 *
 * `stop()` is idempotent: subsequent calls return the same JSON.
 */
export async function startHeapSamplingCapture(
  client: CDP.Client,
  samplingIntervalBytes: number = DEFAULT_SAMPLING_INTERVAL_BYTES,
): Promise<HeapSamplingHandle> {
  await client.HeapProfiler.enable();
  await client.HeapProfiler.startSampling({ samplingInterval: samplingIntervalBytes });

  let result: Promise<string> | undefined;
  return {
    stop() {
      if (!result) {
        result = (async () => {
          const { profile } = await client.HeapProfiler.stopSampling();
          await client.HeapProfiler.disable().catch(() => {});
          return JSON.stringify(profile);
        })();
      }
      return result;
    },
  };
}
