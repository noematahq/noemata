import { describe, expect, test } from 'vitest';
import type * as Plot from '@observablehq/plot';
import {
  axisBands,
  bandsInRange,
  bandBucket,
  resolveAxisRange,
  spanAt,
} from './plot_axis_range.ts';

/** Bucket grid of the latency heatmaps: `roundDown(DurationMs, …)` lower bounds. */
const EDGES = [0, 1, 3, 10, 30, 100, 300, 1000, 3000, 10000, 30000];

/**
 * A band scale like Plot materializes for a heatmap's y: 10 px per band, laid
 * out top-down in domain order (`reverse` flips the order, not the geometry).
 */
function bandScale(domain: unknown[], { bandwidth = 10 } = {}): Plot.Scale {
  const positions = new Map(domain.map((value, index) => [String(value), index * bandwidth]));
  return {
    type: 'band',
    domain,
    range: [0, domain.length * bandwidth],
    bandwidth,
    apply: (value: unknown) => positions.get(String(value)) ?? NaN,
  } as Plot.Scale;
}

/** A linear scale over [0, 100] data → [0, 200] px. */
const linearScale = {
  type: 'linear',
  domain: [0, 100],
  range: [0, 200],
  apply: (value: number) => value * 2,
  invert: (px: number) => px / 2,
} as unknown as Plot.Scale;

describe('axisBands', () => {
  test('a band scale yields each band with its pixel span', () => {
    expect(axisBands(bandScale(['a', 'b']))).toEqual([
      { value: 'a', start: 0, end: 10 },
      { value: 'b', start: 10, end: 20 },
    ]);
  });

  test('a continuous scale has no bands', () => {
    expect(axisBands(linearScale)).toEqual([]);
  });
});

describe('spanAt', () => {
  const bands = axisBands(bandScale([1, 2, 3]));

  test('picks the band containing the pixel', () => {
    expect(spanAt(bands, 15)?.value).toBe(2);
  });

  test('falls back to the nearest band past the axis edge', () => {
    expect(spanAt(bands, -40)?.value).toBe(1);
    expect(spanAt(bands, 400)?.value).toBe(3);
  });
});

describe('bandsInRange', () => {
  const bands = axisBands(bandScale([1, 2, 3, 4]));

  test('covers every band the interval touches', () => {
    expect(bandsInRange(bands, 12, 35).map((band) => band.value)).toEqual([2, 3, 4]);
  });

  test('a zero-height interval still selects the band under it', () => {
    expect(bandsInRange(bands, 25, 25).map((band) => band.value)).toEqual([3]);
  });
});

describe('resolveAxisRange', () => {
  test('bucket edges make a band range half-open, up to the next edge', () => {
    // Bands 100 and 300 selected → everything from 100ms up to (not incl.) 1s.
    expect(resolveAxisRange(bandScale(EDGES), 52, 65, EDGES)).toEqual({
      start: 100,
      end: 1000,
      endInclusive: false,
    });
  });

  test('the top bucket is unbounded above', () => {
    expect(resolveAxisRange(bandScale(EDGES), 101, 105, EDGES)).toEqual({
      start: 30000,
      end: null,
      endInclusive: false,
    });
  });

  test('a single band still commits its bucket — a flat drag selects one row', () => {
    expect(resolveAxisRange(bandScale(EDGES), 55, 55, EDGES)).toEqual({
      start: 100,
      end: 300,
      endInclusive: false,
    });
  });

  test('without declared edges, bands are plain values and the range is closed', () => {
    expect(resolveAxisRange(bandScale([0, 1, 2, 3]), 5, 25)).toEqual({
      start: 0,
      end: 2,
      endInclusive: true,
    });
  });

  test('non-numeric bands commit nothing — that is the categories variant', () => {
    expect(resolveAxisRange(bandScale(['api', 'web']), 0, 15)).toBeNull();
  });

  test('a continuous axis inverts both pixels, clamped to the axis', () => {
    expect(resolveAxisRange(linearScale, 300, 40)).toEqual({
      start: 20,
      end: 100,
      endInclusive: true,
    });
  });

  test('a continuous axis with no invert commits nothing', () => {
    const noInvert = { type: 'linear', domain: [0, 1], range: [0, 1], apply: Number } as Plot.Scale;
    expect(resolveAxisRange(noInvert, 0, 1)).toBeNull();
  });
});

describe('bandBucket', () => {
  test('reads a band as the bucket it opens', () => {
    expect(bandBucket(100, EDGES)).toEqual({ lower: 100, upper: 300 });
    expect(bandBucket(30000, EDGES)).toEqual({ lower: 30000, upper: null });
  });

  test('no edges (or a band outside them) leaves the band unlabelled as a range', () => {
    expect(bandBucket(100, undefined)).toBeNull();
    expect(bandBucket(42, EDGES)).toBeNull();
    expect(bandBucket('api', EDGES)).toBeNull();
  });
});
