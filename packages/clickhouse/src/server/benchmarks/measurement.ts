import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import type { HeapProfiler } from 'node:inspector';

function allocatedBytes(node: HeapProfiler.SamplingHeapProfileNode): number {
  return node.selfSize + node.children.reduce((sum, child) => sum + allocatedBytes(child), 0);
}

export type MeasurementMode = 'time' | 'allocations';
export interface Measurement {
  phase: string;
  wallMs: number;
  cpuMs: number;
  allocatedBytes: number | null;
}
export async function collectGarbage(): Promise<void> {
  assert(global.gc, 'Run with --expose-gc');
  await new Promise<void>((resolve) => setImmediate(resolve));
  global.gc();
}
/** Allocation sampling runs separately from timing samples. */
export async function measure<T>(
  phase: string,
  mode: MeasurementMode,
  rows: Measurement[],
  work: () => Promise<T>,
): Promise<T> {
  const session = mode === 'allocations' ? new Session() : null;
  if (session) {
    session.connect();
    await session.post('HeapProfiler.startSampling', {
      samplingInterval: 16_384,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
  }
  const start = performance.now();
  const cpu = process.cpuUsage();
  try {
    const result = await work();
    const elapsed = process.cpuUsage(cpu);
    const wallMs = performance.now() - start;
    const profile = session ? await session.post('HeapProfiler.stopSampling') : null;
    rows.push({
      phase,
      wallMs,
      cpuMs: (elapsed.user + elapsed.system) / 1000,
      allocatedBytes: profile === null ? null : allocatedBytes(profile.profile.head),
    });
    return result;
  } finally {
    session?.disconnect();
  }
}
