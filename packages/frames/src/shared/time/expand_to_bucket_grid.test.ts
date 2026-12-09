import { describe, expect, it } from 'vitest';
import { expandToBucketGrid } from './expand_to_bucket_grid.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.UTC(2026, 8, 18, 10, 7, 23, 456);

function expand(start: number, end: number) {
  const out = expandToBucketGrid({ start, end }, 'UTC');
  return { start: new Date(out.start).toISOString(), end: new Date(out.end).toISOString() };
}

describe('expandToBucketGrid', () => {
  it('steps by the high-resolution bucket width of the range', () => {
    expect({
      '15m': expand(NOW - 15 * MINUTE, NOW),
      '24h': expand(NOW - 24 * HOUR, NOW),
      '7d': expand(NOW - 7 * 24 * HOUR, NOW),
    }).toEqual({
      '15m': { start: '2026-09-18T09:52:20.000Z', end: '2026-09-18T10:07:30.000Z' },
      '24h': { start: '2026-09-17T10:00:00.000Z', end: '2026-09-18T10:15:00.000Z' },
      '7d': { start: '2026-09-11T10:00:00.000Z', end: '2026-09-18T12:00:00.000Z' },
    });
  });

  it('resolves two instants inside one step to the same window', () => {
    expect(expand(NOW - 15 * MINUTE, NOW)).toEqual(expand(NOW + 5_000 - 15 * MINUTE, NOW + 5_000));
  });

  it('leaves an aligned window unchanged', () => {
    const start = Date.UTC(2026, 8, 18, 9, 0);
    expect(expandToBucketGrid({ start, end: start + HOUR }, 'UTC')).toEqual({
      start,
      end: start + HOUR,
    });
  });

  it('keeps the relative bounds of the range it was given', () => {
    const out = expandToBucketGrid(
      { start: NOW - 15 * MINUTE, end: NOW, from: 'now-15m', to: 'now' },
      'UTC',
    );
    expect({ from: out.from, to: out.to }).toEqual({ from: 'now-15m', to: 'now' });
  });

  it('returns an empty range unchanged', () => {
    const range = { start: NOW, end: NOW };
    expect(expandToBucketGrid(range, 'UTC')).toBe(range);
  });
});
