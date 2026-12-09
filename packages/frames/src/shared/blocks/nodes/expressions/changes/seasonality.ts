/**
 * Seasonal adjustment for change point detection.
 *
 * The segmentation models a series as straight lines with Gaussian
 * noise, so a repeating pattern is not something it can express — it
 * approximates the cycle with segments and reports a change at every
 * turn. On the Numenta benchmark's anomaly-free daily series that is 56
 * changes over 14 cycles.
 *
 * Removing the cycle first turns those into residual noise, which the
 * segmentation does model. The estimate here is the seasonal naive one
 * — a per-phase level over the whole window — rather than a full STL
 * decomposition: it is O(n), it needs no smoothing parameters, and on a
 * window a dashboard would actually show it captures the shape well
 * enough for the residual to be flat.
 */

import { mean, median, medianInPlace, medianSpacing } from './stat.ts';

/** Fewest whole cycles a window must hold before a period is believable. */
const MIN_CYCLES = 4;

/** Shortest period worth looking for, in points. */
const MIN_PERIOD = 4;

/**
 * Fraction of the variance the per-phase profile must explain before
 * the series counts as seasonal. Below this the profile is mostly
 * noise, and subtracting it removes signal rather than season.
 *
 * Swept against three labelled benchmarks: below 0.35 the adjustment
 * starts firing on series that only look periodic and costs accuracy on
 * the Turing Change Point Dataset, above it the gain on genuinely
 * seasonal data stops improving.
 */
const MIN_STRENGTH = 0.35;

/** How close to the strongest autocorrelation peak a shorter lag must be to win. */
const FUNDAMENTAL_TOLERANCE = 0.85;

/** Lags either side a candidate must beat to count as a peak, so a wiggle is not one. */
const PEAK_NEIGHBOURHOOD = 2;

/**
 * Wall-clock cycles worth testing directly when the axis is time. Human
 * activity drives most observability data, so the period is almost
 * always one of these, and checking them costs one pass each — far more
 * reliable than reading it off an autocorrelation.
 */
const WALL_CLOCK_CYCLES_MS = [3_600_000, 86_400_000, 604_800_000];

export interface Seasonality {
  /** Cycle length in points. */
  period: number;
  /** Fraction of the series' variance the per-phase profile explains. */
  strength: number;
}

/**
 * The dominant cycle length in `ys`, or `null` when the series does not
 * repeat.
 *
 * Autocorrelation peaks at every multiple of the true period, so the
 * fundamental is the shortest lag that peaks nearly as high as the
 * strongest one — taking the global maximum would lock on to a harmonic
 * and halve the number of cycles the profile is averaged over.
 */
export function detectPeriod(ys: ArrayLike<number>, xs?: ArrayLike<number>): Seasonality | null {
  const wallClock = xs === undefined ? null : wallClockPeriod(ys, xs);
  if (wallClock !== null) {
    return wallClock;
  }
  return autocorrelationPeriod(ys);
}

/**
 * The strongest of an hour, a day and a week, measured in points from
 * the axis spacing — used only when the spacing is regular enough for a
 * cycle to land on a whole number of points.
 */
function wallClockPeriod(ys: ArrayLike<number>, xs: ArrayLike<number>): Seasonality | null {
  const n = xs.length;
  if (n < 2) {
    return null;
  }
  const step = medianSpacing(xs);
  if (!(step > 0)) {
    return null;
  }
  let best: Seasonality | null = null;
  for (const cycle of WALL_CLOCK_CYCLES_MS) {
    const period = Math.round(cycle / step);
    // The cycle has to be a clean multiple of the spacing, or the phase
    // slips a little every cycle and the profile blurs into the mean.
    if (period < MIN_PERIOD || Math.abs(period * step - cycle) > step / 2) {
      continue;
    }
    if (n < MIN_CYCLES * period) {
      continue;
    }
    const strength = seasonalStrength(ys, period);
    if (strength >= MIN_STRENGTH && (best === null || strength > best.strength)) {
      best = { period, strength };
    }
  }
  return best;
}

function autocorrelationPeriod(ys: ArrayLike<number>): Seasonality | null {
  const n = ys.length;
  const maxLag = Math.floor(n / MIN_CYCLES);
  if (maxLag < MIN_PERIOD) {
    return null;
  }

  const level = mean(ys);
  const centered = new Float64Array(n);
  let variance = 0;
  for (let i = 0; i < n; i += 1) {
    centered[i] = ys[i] - level;
    variance += centered[i] * centered[i];
  }
  if (!(variance > 0)) {
    return null;
  }

  // Biased autocorrelation (divided by the full variance rather than by
  // the overlap), which damps long lags and keeps the search from
  // drifting to the end of the series.
  const acf = new Float64Array(maxLag + 1);
  for (let lag = 1; lag <= maxLag; lag += 1) {
    let sum = 0;
    for (let i = lag; i < n; i += 1) {
      sum += centered[i] * centered[i - lag];
    }
    acf[lag] = sum / variance;
  }

  // A smooth series correlates with its own recent past at every short
  // lag, and that ridge is taller than any seasonal peak — on real
  // five-minute KPI data it tops out at lag 5 while the daily cycle sits
  // at 288. Start the search past the first trough, which is where the
  // decay ends and periodic structure begins.
  const searchFrom = Math.max(firstTrough(acf, maxLag), MIN_PERIOD);
  if (searchFrom >= maxLag) {
    return null;
  }

  const isPeak = (lag: number) => {
    for (
      let i = Math.max(searchFrom, lag - PEAK_NEIGHBOURHOOD);
      i <= Math.min(maxLag, lag + PEAK_NEIGHBOURHOOD);
      i += 1
    ) {
      if (acf[i] > acf[lag]) {
        return false;
      }
    }
    return true;
  };

  let peak = 0;
  for (let lag = searchFrom; lag <= maxLag; lag += 1) {
    if (acf[lag] > peak && isPeak(lag)) {
      peak = acf[lag];
    }
  }
  if (peak <= 0) {
    return null;
  }

  // Autocorrelation peaks at every multiple of the true period, so take
  // the shortest lag that peaks nearly as high as the tallest one.
  let period = 0;
  for (let lag = searchFrom; lag <= maxLag; lag += 1) {
    if (acf[lag] >= peak * FUNDAMENTAL_TOLERANCE && isPeak(lag)) {
      period = lag;
      break;
    }
  }
  if (period < MIN_PERIOD) {
    return null;
  }

  const strength = seasonalStrength(ys, period);
  return strength >= MIN_STRENGTH ? { period, strength } : null;
}

/**
 * The lag where the autocorrelation stops falling — the end of the
 * short-lag decay every smooth series has, and the start of the range
 * where a peak means a cycle rather than continuity.
 */
function firstTrough(acf: Float64Array, maxLag: number): number {
  for (let lag = 1; lag < maxLag; lag += 1) {
    if (acf[lag + 1] >= acf[lag]) {
      return lag;
    }
  }
  return maxLag;
}

/**
 * Fraction of the series' variance explained by the per-phase mean at
 * `period` — the same quantity a seasonal-strength diagnostic reports,
 * and the gate on whether subtracting the profile is worth doing.
 */
export function seasonalStrength(ys: ArrayLike<number>, period: number): number {
  const n = ys.length;
  if (n < MIN_CYCLES * period) {
    return 0;
  }
  const level = mean(ys);
  let total = 0;
  for (let i = 0; i < n; i += 1) {
    total += (ys[i] - level) ** 2;
  }
  if (!(total > 0)) {
    return 0;
  }
  const profile = phaseProfile(ys, period, mean, 0);
  let explained = 0;
  for (let i = 0; i < n; i += 1) {
    explained += (profile[i % period] - level) ** 2;
  }
  return explained / total;
}

/**
 * Per-phase level: `reduce` applied to the values sharing each phase, in
 * series order, and `empty` for a phase without values. The values are
 * passed in a scratch buffer that `reduce` may reorder.
 */
export function phaseProfile(
  ys: ArrayLike<number>,
  period: number,
  reduce: (values: Float64Array) => number,
  empty: number,
): Float64Array {
  const n = ys.length;
  const scratch = new Float64Array(Math.ceil(n / period));
  const profile = new Float64Array(period);
  for (let phase = 0; phase < period; phase += 1) {
    let count = 0;
    for (let i = phase; i < n; i += period) {
      scratch[count] = ys[i];
      count += 1;
    }
    if (count === 0) {
      profile[phase] = empty;
    } else {
      profile[phase] = reduce(count === scratch.length ? scratch : scratch.subarray(0, count));
    }
  }
  return profile;
}

/**
 * `ys` with the cycle at `period` removed, recentred on the profile's
 * own level so the result keeps the units and rough position of the
 * input — a step in the adjusted series is the same step in the
 * original one.
 *
 * The profile is a per-phase median rather than a mean: a spike lands
 * in one phase, and a mean would smear a fraction of it across every
 * cycle, turning one outlier into a periodic artefact.
 */
export function deseasonalize(ys: ArrayLike<number>, period: number): Float64Array {
  const profile = phaseProfile(ys, period, medianInPlace, 0);
  const level = median(profile);
  const out = new Float64Array(ys.length);
  for (let i = 0; i < ys.length; i += 1) {
    out[i] = ys[i] - profile[i % period] + level;
  }
  return out;
}
