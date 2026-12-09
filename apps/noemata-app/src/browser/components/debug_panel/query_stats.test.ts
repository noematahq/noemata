import { describe, expect, it } from 'vitest';
import type { RunQuery } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import { formatMilliseconds, queryChips, queryStats } from './query_stats.ts';

const BASE: RunQuery = {
  id: 'q1',
  sourceSQL: 'SELECT 1',
  compiledSQL: 'SELECT 1',
  owner: { id: 'body/0' },
  start: 1_000,
  end: 1_250,
  status: 'ok',
};

describe('queryStats', () => {
  it('reports the timing, then only the figures the span carries', () => {
    expect(queryStats(BASE)).toEqual([
      { label: 'Total', value: '250 ms' },
      { label: 'Database', value: '0 ms' },
    ]);
    expect(
      queryStats({
        ...BASE,
        serverElapsedMs: 120,
        returnedRows: 1_500,
        scannedRows: 2_400_000,
        scannedBytes: 340_000_000,
        memoryBytes: 52_000_000,
      }),
    ).toEqual([
      { label: 'Total', value: '250 ms' },
      { label: 'Database', value: '120 ms' },
      { label: 'Rows', value: '1.5K' },
      { label: 'Scanned rows', value: '2.4M' },
      { label: 'Scanned', value: '340 MB' },
      { label: 'Peak memory', value: '52 MB' },
    ]);
  });
});

describe('formatMilliseconds', () => {
  it('formats whole milliseconds with a thousands separator and marks sub-millisecond durations', () => {
    expect([0, 0.4, 6.6, 1048.2].map(formatMilliseconds)).toEqual([
      '0 ms',
      '<1 ms',
      '7 ms',
      '1,048 ms',
    ]);
  });
});

describe('queryChips', () => {
  it('badges failures, cancellations, and the cache outcome', () => {
    expect(queryChips(BASE)).toEqual([]);
    expect(queryChips({ ...BASE, status: 'error', cache: 'miss' })).toEqual([
      { label: 'error', colorPalette: 'red' },
      { label: 'cache miss', colorPalette: 'gray' },
    ]);
    expect(queryChips({ ...BASE, status: 'cancelled' })).toEqual([
      { label: 'cancelled', colorPalette: 'gray' },
    ]);
  });
});
