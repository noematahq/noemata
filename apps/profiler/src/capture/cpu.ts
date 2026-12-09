export interface CpuCaptureHandle {
  /** Stop the profiler and return the `.cpuprofile` JSON content. */
  stop(): Promise<string>;
}

/**
 * The slice of `CDP.Client` this module drives. Narrower than the full client
 * so a test can supply a double without restating the whole CDP surface; a real
 * `CDP.Client` satisfies it structurally.
 */
export interface CpuProfilerClient {
  Profiler: {
    enable(): Promise<unknown>;
    setSamplingInterval(params: { interval: number }): Promise<unknown>;
    start(): Promise<unknown>;
    stop(): Promise<{ profile: unknown }>;
    disable(): Promise<unknown>;
  };
}

/**
 * Enable and start V8's CPU profiler over CDP. The returned handle's
 * `stop()` returns the serialized `.cpuprofile` JSON (Speedscope /
 * Chrome DevTools / VS Code all read this format natively).
 *
 * `stop()` is idempotent: subsequent calls return the same JSON string
 * captured by the first call rather than issuing another CDP command
 * against an already-stopped session.
 *
 * `samplingIntervalUs` must be set before `start()` — V8 reads it when the
 * profiler starts and ignores later changes. The default (1000 µs) is far too
 * coarse to compare individual call frames: a frame costing 40 ms of a 30 s run
 * lands ~40 samples, so Poisson noise alone is ~16%. Drop it to 100 µs when the
 * question is "did this frame get cheaper", and accept the larger file.
 */
export async function startCpuCapture(
  client: CpuProfilerClient,
  samplingIntervalUs?: number,
): Promise<CpuCaptureHandle> {
  await client.Profiler.enable();
  if (samplingIntervalUs !== undefined) {
    await client.Profiler.setSamplingInterval({ interval: samplingIntervalUs });
  }
  await client.Profiler.start();

  let result: Promise<string> | undefined;
  return {
    stop() {
      if (!result) {
        result = (async () => {
          const { profile } = await client.Profiler.stop();
          await client.Profiler.disable().catch(() => {});
          return JSON.stringify(profile);
        })();
      }
      return result;
    },
  };
}
