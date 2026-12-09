import { describe, expect, test } from 'vitest';
import { gaussianLinearCost, pelt, type SegmentCostModel } from './pelt.ts';

/** Deterministic PRNG (mulberry32) so the fuzz is stable across runs. */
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

function gaussian(random: () => number): () => number {
  return () => {
    let sum = 0;
    for (let i = 0; i < 12; i += 1) {
      sum += random();
    }
    return sum - 6;
  };
}

const indices = (n: number) => Float64Array.from({ length: n }, (_, i) => i);

/** The unpruned O(n²) dynamic program — the ground truth pelt must match. */
function exactSegmentation(
  model: SegmentCostModel,
  length: number,
  minSegmentSize: number,
): number[] {
  const { cost } = model;
  const penalty = Math.max(model.penalty, 0);
  const best = new Float64Array(length + 1).fill(Infinity);
  best[0] = -penalty;
  const previous = new Int32Array(length + 1);
  for (let end = minSegmentSize; end <= length; end += 1) {
    for (let start = 0; start + minSegmentSize <= end; start += 1) {
      if (best[start] === Infinity) {
        continue;
      }
      const total = best[start] + cost(start, end) + penalty;
      if (total < best[end]) {
        best[end] = total;
        previous[end] = start;
      }
    }
  }
  const breaks: number[] = [];
  let at = length;
  while (at > 0) {
    const start = previous[at];
    if (start > 0) {
      breaks.push(start);
    }
    at = start;
  }
  return breaks.reverse();
}

function objective(model: SegmentCostModel, breaks: readonly number[], length: number): number {
  const bounds = [0, ...breaks, length];
  let total = Math.max(model.penalty, 0) * breaks.length;
  for (let i = 0; i < bounds.length - 1; i += 1) {
    total += model.cost(bounds[i], bounds[i + 1]);
  }
  return total;
}

describe('pelt', () => {
  test('places the break at the first index of the new regime', () => {
    const y = Float64Array.from({ length: 40 }, (_, i) => (i < 20 ? 0 : 10));
    const model = { cost: gaussianLinearCost(indices(40), y, 0.01), penalty: 8 };
    expect(pelt(model, 40, 5)).toEqual([20]);
  });

  test('finds several breaks and returns them ascending', () => {
    const y = Float64Array.from({ length: 60 }, (_, i) => (i < 20 ? 0 : i < 40 ? 10 : -5));
    const model = { cost: gaussianLinearCost(indices(60), y, 0.01), penalty: 8 };
    expect(pelt(model, 60, 5)).toEqual([20, 40]);
  });

  test('returns no break when the series is too short to split', () => {
    const y = Float64Array.from({ length: 9 }, (_, i) => (i < 4 ? 0 : 10));
    const model = { cost: gaussianLinearCost(indices(9), y, 0.01), penalty: 8 };
    expect(pelt(model, 9, 5)).toEqual([]);
  });

  test('clamps a negative penalty instead of pruning the recursion apart', () => {
    const noise = gaussian(rng(21));
    const y = Float64Array.from({ length: 50 }, (_, i) => (i < 25 ? 0 : 8) + noise() * 0.5);
    const cost = gaussianLinearCost(indices(50), y, 0.05);
    expect(pelt({ cost, penalty: -5 }, 50, 5)).toEqual(pelt({ cost, penalty: 0 }, 50, 5));
  });

  /**
   * The pruning inequality assumes a subadditive cost; the additive
   * variance floor keeps it so (a hard `max` clamp broke it — the old
   * form returned provably suboptimal segmentations on ~0.3% of noisy
   * series). Every fuzzed series must match the unpruned DP exactly,
   * across floor regimes from negligible to dominant.
   */
  test('matches the unpruned exact DP across fuzzed series and floor regimes', () => {
    const random = rng(1234);
    const noise = gaussian(random);
    for (let trial = 0; trial < 300; trial += 1) {
      const n = 30 + Math.floor(random() * 30);
      const shape = trial % 4;
      const stepAt = 10 + Math.floor(random() * (n - 20));
      const y = new Float64Array(n);
      for (let i = 0; i < n; i += 1) {
        const base =
          shape === 0
            ? 0
            : shape === 1
              ? i < stepAt
                ? 0
                : 2
              : shape === 2
                ? i < stepAt
                  ? 0
                  : (i - stepAt) * 0.2
                : 0;
        const sigma = shape === 3 && i >= stepAt ? 3 : 1;
        y[i] = base + noise() * sigma;
      }
      const floor = [1e-9, 0.05, 0.5][trial % 3];
      const penalty = 3 + random() * 12;
      const model = { cost: gaussianLinearCost(indices(n), y, floor), penalty };
      const fast = pelt(model, n, 5);
      const exact = exactSegmentation(model, n, 5);
      if (JSON.stringify(fast) !== JSON.stringify(exact)) {
        // Distinct segmentations are acceptable only as exact ties.
        expect(objective(model, fast, n)).toBeCloseTo(objective(model, exact, n), 9);
      }
    }
  });
});
