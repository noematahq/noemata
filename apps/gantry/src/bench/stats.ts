/** Robust summary statistics for a sample (median + MAD spread), matching the eval's `analyze.mjs`. */
export interface Stats {
  n: number;
  min: number;
  median: number;
  p95: number;
  max: number;
  mean: number;
  spread: number;
  /** Median absolute deviation — a contention-robust spread. */
  mad: number;
}

/**
 * Round for readable output without destroying resolution; `null`/non-finite
 * passes through as `null`. Sub-unit metrics (Lighthouse score 0–1, CLS) keep
 * three decimals — rounding those to one decimal collapsed `0.94`→`0.9` and
 * `0.96`→`1.0` — while larger values (millisecond timings, row counts) round to
 * whole numbers.
 */
export function round(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value)) {
    return null;
  }
  const decimals = Math.abs(value) < 10 ? 3 : 0;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Filter out null/non-finite samples and return the rest sorted ascending. */
function sortedFinite(samples: Array<number | null | undefined>): number[] {
  return samples
    .filter((value): value is number => value != null && Number.isFinite(value))
    .sort((a, b) => a - b);
}

/** Compute {@link Stats} over the finite values of `samples`, or `null` when empty. */
export function stats(samples: Array<number | null | undefined>): Stats | null {
  const sorted = sortedFinite(samples);
  if (sorted.length === 0) {
    return null;
  }
  const quantile = (p: number): number =>
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
  const mean = sorted.reduce((sum, value) => sum + value, 0) / sorted.length;
  const median = quantile(0.5);
  const deviations = sorted.map((value) => Math.abs(value - median)).sort((a, b) => a - b);
  return {
    n: sorted.length,
    min: round(sorted[0]) ?? 0,
    median: round(median) ?? 0,
    p95: round(quantile(0.95)) ?? 0,
    max: round(sorted[sorted.length - 1]) ?? 0,
    mean: round(mean) ?? 0,
    spread: round(sorted[sorted.length - 1] - sorted[0]) ?? 0,
    mad: round(deviations[Math.floor(deviations.length / 2)]) ?? 0,
  };
}

/** The median of a sample, or `null` when empty — without the full {@link stats} (no MAD sort). */
export function median(samples: Array<number | null | undefined>): number | null {
  const sorted = sortedFinite(samples);
  if (sorted.length === 0) {
    return null;
  }
  return round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.5))]);
}
