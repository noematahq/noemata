import type * as Plot from '@observablehq/plot';

/**
 * Largest domain span, relative to the domain's magnitude, that counts as
 * floating-point noise. Summing doubles accumulates error near 1e-15 relative.
 */
const RELATIVE_NOISE = 1e-12;

/**
 * Plot scale types that map numbers continuously. A band or point scale can
 * hold numeric categories, which have no midpoint.
 */
const CONTINUOUS_NUMERIC_TYPES: ReadonlySet<string> = new Set([
  'linear',
  'pow',
  'sqrt',
  'log',
  'symlog',
]);

/**
 * Significant digits of the collapsed tick label. Six digits keep a small value
 * such as `0.0001` readable and round away the noise, which sits near the
 * 15th digit.
 */
const COLLAPSED_TICK_FORMAT = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 6 });

/**
 * Returns a collapsed domain when a materialized continuous numeric scale spans
 * only floating-point noise. Returns `null` for other domains. A collapsed
 * domain lets Plot render a near-constant series with one tick and the line at
 * mid-height.
 */
export function collapseFloatNoiseDomain(scale: Plot.Scale | undefined): [number, number] | null {
  if (scale?.type == null || !CONTINUOUS_NUMERIC_TYPES.has(scale.type)) {
    return null;
  }
  const domain = scale.domain === undefined ? [] : [...scale.domain];
  if (domain.length !== 2) {
    return null;
  }
  const [lo, hi] = domain;
  if (typeof lo !== 'number' || typeof hi !== 'number' || lo === hi) {
    return null;
  }
  if (Math.abs(hi - lo) > RELATIVE_NOISE * Math.max(Math.abs(lo), Math.abs(hi))) {
    return null;
  }
  const mid = (lo + hi) / 2;
  return [mid, mid];
}

/** Formats the single tick of a collapsed domain that has no authored format. */
export function formatCollapsedTick(value: unknown): string {
  return typeof value === 'number' ? COLLAPSED_TICK_FORMAT.format(value) : String(value);
}
