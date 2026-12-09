import assert from 'node:assert/strict';
import type { Measurement, MeasurementMode } from './measurement.ts';

export interface Sample {
  revision: string;
  machine: { platform: string; arch: string; cpu: string | undefined; cores: number };
  dirty: boolean;
  node: string;
  fixtureHash: string;
  recordingHash: string;
  sample: number;
  name: string;
  mode: MeasurementMode;
  rows: Measurement[];
  queryCounts: number[];
  retainedHeapBytes: number;
  outcome: string;
  requestSet: string;
}
export function median(values: number[]): number {
  assert(values.length > 0);
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}
/** Primary page total includes document setup; steady workflows exclude occurrence zero. */
export function phaseGroups(sample: Sample): Record<string, Measurement[]> {
  const select = (...names: string[]) => sample.rows.filter((row) => names.includes(row.phase));
  if (sample.rows.some((row) => row.phase === 'page.first')) {
    return { modules: select('modules'), 'page.cold': select('prepare', 'page.first') };
  }
  return {
    modules: select('modules'),
    'workflow.first': select('prepare', 'workflow.view', 'workflow.0'),
    'workflow.following': sample.rows.filter(
      (row) => /^workflow\.\d+$/.test(row.phase) && row.phase !== 'workflow.0',
    ),
  };
}
export function summarize(samples: Sample[]) {
  const groups = new Map<string, { wallMs: number[]; cpuMs: number[]; allocatedBytes: number[] }>();
  for (const sample of samples) {
    for (const [phase, rows] of Object.entries(phaseGroups(sample))) {
      assert(rows.length > 0, `Empty phase ${phase}`);
      const key = `${sample.name}/${sample.mode}/${phase}`;
      const group = groups.get(key) ?? { wallMs: [], cpuMs: [], allocatedBytes: [] };
      const divisor = phase === 'workflow.following' ? rows.length : 1;
      group.wallMs.push(rows.reduce((sum, row) => sum + row.wallMs, 0) / divisor);
      group.cpuMs.push(rows.reduce((sum, row) => sum + row.cpuMs, 0) / divisor);
      if (sample.mode === 'allocations') {
        group.allocatedBytes.push(
          rows.reduce((sum, row) => {
            assert(row.allocatedBytes !== null);
            return sum + row.allocatedBytes;
          }, 0) / divisor,
        );
      }
      groups.set(key, group);
    }
  }
  return Object.fromEntries(
    [...groups].map(([key, values]) => [
      key,
      {
        samples: values.cpuMs.length,
        wallMs: median(values.wallMs),
        cpuMs: median(values.cpuMs),
        allocatedBytes: values.allocatedBytes.length ? median(values.allocatedBytes) : null,
      },
    ]),
  );
}
export function assertComparable(base: Sample[], candidate: Sample[]): void {
  for (const set of [base, candidate]) {
    assert(set.length > 0, 'Empty results');
    assert.equal(new Set(set.map((sample) => sample.revision)).size, 1, 'Mixed revisions');
    assert(
      set.every((sample) => !sample.dirty),
      'Commit benchmark changes before a revision comparison',
    );
  }
  const key = (sample: Sample) => `${sample.name}/${sample.mode}`;
  assert.deepEqual([...new Set(base.map(key))].sort(), [...new Set(candidate.map(key))].sort());
  const expected = new Map(base.map((sample) => [key(sample), sample]));
  for (const sample of [...base, ...candidate]) {
    const previous = expected.get(key(sample))!;
    for (const field of [
      'machine',
      'fixtureHash',
      'recordingHash',
      'node',
      'outcome',
      'requestSet',
      'queryCounts',
    ] as const) {
      assert.deepEqual(sample[field], previous[field], `${key(sample)} ${field} differs`);
    }
  }
}
