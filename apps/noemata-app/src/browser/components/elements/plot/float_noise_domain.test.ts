import * as Plot from '@observablehq/plot';
import { describe, expect, it } from 'vitest';
import { collapseFloatNoiseDomain, formatCollapsedTick } from './float_noise_domain.ts';

describe('collapseFloatNoiseDomain', () => {
  it('collapses a domain that spans only floating-point noise', () => {
    const scale = Plot.scale({ y: { domain: [17.442999999999998, 17.443000000000001] } });
    const [lo, hi] = collapseFloatNoiseDomain(scale) ?? [];
    expect(lo).toBe(hi);
    expect(lo).toBeCloseTo(17.443, 12);
  });

  it('keeps a domain with a real span', () => {
    expect(collapseFloatNoiseDomain(Plot.scale({ y: { domain: [17.4, 17.5] } }))).toBeNull();
    expect(collapseFloatNoiseDomain(Plot.scale({ y: { domain: [0, 1e-20] } }))).toBeNull();
  });

  it('keeps a constant domain', () => {
    expect(collapseFloatNoiseDomain(Plot.scale({ y: { domain: [3, 3] } }))).toBeNull();
  });

  it('ignores missing, temporal, and categorical scales', () => {
    expect(collapseFloatNoiseDomain(undefined)).toBeNull();
    const time = Plot.scale({ x: { type: 'utc', domain: [new Date(0), new Date(1)] } });
    expect(collapseFloatNoiseDomain(time)).toBeNull();
    expect(
      collapseFloatNoiseDomain(Plot.scale({ x: { type: 'band', domain: ['a', 'b'] } })),
    ).toBeNull();
  });

  it('keeps numeric categories on band and point scales', () => {
    const categories = [1000000000000, 1000000000001];
    for (const type of ['band', 'point'] as const) {
      expect(collapseFloatNoiseDomain(Plot.scale({ y: { type, domain: categories } }))).toBeNull();
    }
  });

  it('collapses on other continuous numeric scales', () => {
    const scale = Plot.scale({
      y: { type: 'log', domain: [17.442999999999998, 17.443000000000001] },
    });
    expect(collapseFloatNoiseDomain(scale)).not.toBeNull();
  });
});

describe('formatCollapsedTick', () => {
  it('keeps six significant digits', () => {
    expect(formatCollapsedTick(17.442999999999998)).toBe('17.443');
    expect(formatCollapsedTick(0.0001)).toBe('0.0001');
    expect(formatCollapsedTick(0.000123456789)).toBe('0.000123457');
  });
});
