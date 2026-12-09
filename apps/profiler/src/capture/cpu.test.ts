import { describe, expect, it } from 'vitest';
import { startCpuCapture, type CpuProfilerClient } from './cpu.ts';

/** Records the CDP calls in order, so the test can assert on sequence. */
function fakeClient(profile: unknown = { nodes: [] }): {
  client: CpuProfilerClient;
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    client: {
      Profiler: {
        enable: async () => void calls.push('enable'),
        setSamplingInterval: async ({ interval }) =>
          void calls.push(`setSamplingInterval:${interval}`),
        start: async () => void calls.push('start'),
        stop: async () => {
          calls.push('stop');
          return { profile };
        },
        disable: async () => void calls.push('disable'),
      },
    },
  };
}

describe('startCpuCapture', () => {
  it('sets the sampling interval BEFORE start (V8 reads it at start)', async () => {
    const { client, calls } = fakeClient();
    await startCpuCapture(client, 100);
    expect(calls).toEqual(['enable', 'setSamplingInterval:100', 'start']);
  });

  it('leaves the interval alone when none is requested', async () => {
    const { client, calls } = fakeClient();
    await startCpuCapture(client);
    expect(calls).toEqual(['enable', 'start']);
  });

  it('serializes the profile returned by stop', async () => {
    const { client } = fakeClient({ nodes: [{ id: 1 }] });
    const handle = await startCpuCapture(client);
    expect(JSON.parse(await handle.stop())).toEqual({ nodes: [{ id: 1 }] });
  });

  it('is idempotent: a second stop reuses the first capture', async () => {
    const { client, calls } = fakeClient();
    const handle = await startCpuCapture(client);
    const [first, second] = await Promise.all([handle.stop(), handle.stop()]);

    expect(first).toBe(second);
    expect(calls.filter((c) => c === 'stop')).toEqual(['stop']);
  });
});
