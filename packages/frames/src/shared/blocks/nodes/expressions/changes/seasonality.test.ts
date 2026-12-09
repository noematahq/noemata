import { describe, expect, test } from 'vitest';
import { deseasonalize, detectPeriod, seasonalStrength } from './seasonality.ts';

/** Deterministic uniform PRNG, so every fixture below is reproducible. */
function rng(seed: number): () => number {
  let state = seed;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Approximately N(0,1) via the central limit of 12 uniforms. */
function gaussian(random: () => number): () => number {
  return () => {
    let sum = 0;
    for (let i = 0; i < 12; i += 1) {
      sum += random();
    }
    return sum - 6;
  };
}

/** Five-minute buckets, so a day is 288 of them. */
const STEP_MS = 5 * 60_000;
const timeAxis = (n: number) =>
  Array.from({ length: n }, (_, i) => 1_700_000_000_000 + i * STEP_MS);

/** A daily cycle plus optional noise, sampled at five-minute buckets. */
function daily(days: number, amplitude = 10, noise = 0, seed = 1): number[] {
  const next = gaussian(rng(seed));
  return Array.from({ length: days * 288 }, (_, i) => {
    const phase = (2 * Math.PI * (i % 288)) / 288;
    return 50 + amplitude * Math.sin(phase) + noise * next();
  });
}

describe('detectPeriod', () => {
  test('finds a day from the time axis', () => {
    const ys = daily(7);
    expect(detectPeriod(ys, timeAxis(ys.length))?.period).toBe(288);
  });

  test('finds the cycle without a time axis, from autocorrelation alone', () => {
    const ys = daily(7);
    expect(detectPeriod(ys)?.period).toBe(288);
  });

  test('is not fooled by the short-lag correlation every smooth series has', () => {
    // A random walk correlates strongly with its own recent past at
    // every short lag and repeats at none of them.
    const next = gaussian(rng(7));
    let value = 0;
    const ys = Array.from({ length: 2016 }, () => {
      value += next();
      return value;
    });
    expect(detectPeriod(ys, timeAxis(ys.length))).toBeNull();
  });

  test('reports nothing when the window holds too few cycles to estimate one', () => {
    const ys = daily(2);
    expect(detectPeriod(ys, timeAxis(ys.length))).toBeNull();
  });

  test('reports nothing for a flat series with no cycle', () => {
    const next = gaussian(rng(3));
    const ys = Array.from({ length: 2016 }, () => 50 + next());
    expect(detectPeriod(ys, timeAxis(ys.length))).toBeNull();
  });
});

describe('seasonalStrength', () => {
  test('is near 1 for a pure cycle and near 0 for a series without one', () => {
    expect(seasonalStrength(daily(7), 288)).toBeGreaterThan(0.95);
    const next = gaussian(rng(5));
    const flat = Array.from({ length: 2016 }, () => 50 + next());
    expect(seasonalStrength(flat, 288)).toBeLessThan(0.2);
  });
});

describe('deseasonalize', () => {
  test('flattens the cycle and keeps the level', () => {
    const ys = daily(7);
    const adjusted = deseasonalize(ys, 288);
    const spread = (values: ArrayLike<number>) => {
      let min = Infinity;
      let max = -Infinity;
      for (let i = 0; i < values.length; i += 1) {
        min = Math.min(min, values[i]);
        max = Math.max(max, values[i]);
      }
      return max - min;
    };
    expect(spread(ys)).toBeGreaterThan(19);
    expect(spread(adjusted)).toBeLessThan(0.5);
    expect(adjusted[0]).toBeCloseTo(50, 0);
  });

  test('leaves a step in place while removing the cycle around it', () => {
    const ys = daily(7).map((v, i) => (i >= 1008 ? v + 8 : v));
    const adjusted = deseasonalize(ys, 288);
    const mean = (from: number, to: number) => {
      let sum = 0;
      for (let i = from; i < to; i += 1) {
        sum += adjusted[i];
      }
      return sum / (to - from);
    };
    expect(mean(1100, 2016) - mean(0, 900)).toBeCloseTo(8, 0);
  });

  test('profiles a series that ends mid-cycle from every phase', () => {
    // 2116 points at period 288: the first 100 phases hold eight values,
    // the rest seven.
    const ys = daily(8).slice(0, 2116);
    const adjusted = deseasonalize(ys, 288);
    let min = Infinity;
    let max = -Infinity;
    for (const value of adjusted) {
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
    expect(max - min).toBeLessThan(0.5);
  });

  test('reads a typed array the same as a plain one', () => {
    const ys = daily(7, 10, 2, 3);
    expect(deseasonalize(Float64Array.from(ys), 288)).toEqual(deseasonalize(ys, 288));
    expect(detectPeriod(Float64Array.from(ys), Float64Array.from(timeAxis(ys.length)))).toEqual(
      detectPeriod(ys, timeAxis(ys.length)),
    );
  });
});
