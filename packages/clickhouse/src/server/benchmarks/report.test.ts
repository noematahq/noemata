import { describe, expect, test } from 'vitest';
import { assertComparable, median, summarize, type Sample } from './report.ts';
import { occurrenceEnd, EPOCH } from './cases.ts';

function sample(overrides: Partial<Sample> = {}): Sample {
  return {
    revision: 'abc',
    machine: { platform: 'darwin', arch: 'arm64', cpu: 'test', cores: 4 },
    dirty: false,
    node: 'v24',
    fixtureHash: 'packs',
    recordingHash: 'responses',
    sample: 0,
    name: 'burn-raw',
    mode: 'time',
    rows: [],
    queryCounts: [1, 1],
    retainedHeapBytes: 0,
    outcome: 'output',
    requestSet: 'requests',
    ...overrides,
  };
}
describe('benchmark reports', () => {
  test('separates startup, first occurrence, and subsequent occurrences', () => {
    const rows = [
      'modules',
      'prepare',
      'workflow.view',
      'workflow.0',
      'workflow.1',
      'workflow.2',
    ].map((phase, index) => ({
      phase,
      cpuMs: index + 1,
      wallMs: 2 * (index + 1),
      allocatedBytes: null,
    }));
    expect(summarize([sample({ rows })])).toEqual({
      'burn-raw/time/modules': { samples: 1, cpuMs: 1, wallMs: 2, allocatedBytes: null },
      'burn-raw/time/workflow.first': { samples: 1, cpuMs: 9, wallMs: 18, allocatedBytes: null },
      'burn-raw/time/workflow.following': {
        samples: 1,
        cpuMs: 5.5,
        wallMs: 11,
        allocatedBytes: null,
      },
    });
    expect(median([20, 1, 3, 5])).toBe(4);
  });
  test('rejects incompatible inputs, changed outputs, and mixed revisions', () => {
    for (const changes of [
      { fixtureHash: 'changed' },
      { recordingHash: 'changed' },
      { node: 'v25' },
      { outcome: 'changed' },
      { requestSet: 'changed' },
      { queryCounts: [0] },
      { dirty: true },
    ]) {
      expect(() => assertComparable([sample()], [sample(changes)])).toThrow();
    }
    expect(() => assertComparable([sample(), sample({ revision: 'other' })], [sample()])).toThrow();
    expect(() => assertComparable([sample()], [sample({ revision: 'other' })])).not.toThrow();
  });
  test('coverage samples cross the catalog boundary and edges stay unaligned', () => {
    expect([occurrenceEnd('coverage', 0) - EPOCH, occurrenceEnd('coverage', 23) - EPOCH]).toEqual([
      -720_000, 660_000,
    ]);
    expect([occurrenceEnd('rollup', 5) % 60_000, occurrenceEnd('edges', 5) % 60_000]).toEqual([
      0, 17_037,
    ]);
  });
});
