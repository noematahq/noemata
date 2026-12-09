import { describe, expect, it } from 'vitest';
import { median, round, stats } from './stats.ts';

describe('stats', () => {
  it('keeps sub-unit precision, rounds large values to whole numbers, passes null/non-finite through', () => {
    // Sub-unit metrics (score, CLS) keep three decimals…
    expect(round(0.9456)).toBe(0.946);
    expect(round(0.043)).toBe(0.043);
    // …larger values (ms timings, row counts) round to whole numbers.
    expect(round(10523.456)).toBe(10523);
    expect(round(null)).toBeNull();
    expect(round(Number.NaN)).toBeNull();
    expect(round(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('ignores null/non-finite samples and reports the median', () => {
    expect(median([3, 1, 2, null, Number.NaN])).toBe(2);
    expect(median([])).toBeNull();
  });

  it('computes a robust summary', () => {
    const result = stats([10, 20, 30, 40, 50]);
    expect(result).not.toBeNull();
    expect(result?.n).toBe(5);
    expect(result?.min).toBe(10);
    expect(result?.max).toBe(50);
    expect(result?.median).toBe(30);
    expect(result?.spread).toBe(40);
    expect(result?.mad).toBe(10);
  });
});
