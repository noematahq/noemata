import type {
  BaselineCyclePeriod,
  BaselineModel,
} from '@noemata/frames-schema/blocks/nodes/expressions/baseline/baseline_schema.ts';
import { detectPeriod, phaseProfile } from '../changes/seasonality.ts';
import { median, medianInPlace, medianSpacing, robustScale } from '../changes/stat.ts';
import type { SeriesGroup } from '../series_input.ts';

/** The axis and value arrays of one series, ascending by axis. */
type BaselineSeries = Pick<SeriesGroup, 'x' | 'y'>;

/** The model that actually produced `expected` — `cycle` and `trend` fall back to `level`. */
type BaselineModelTag = 'cycle' | 'trend' | 'level';

export interface BaselineFit {
  model: BaselineModelTag;
  /** Expected value per point of the fitted series, ascending by axis. */
  expected: Float64Array;
  /** Robust standard deviation of the residuals around the expectation. */
  scale: number;
}

const WALL_CLOCK_MS: Record<'hour' | 'day' | 'week', number> = {
  hour: 3_600_000,
  day: 86_400_000,
  week: 604_800_000,
};

/**
 * A named or numeric period needs at least this many full cycles in
 * the window, so every phase has more than one observation behind its
 * median. (`'auto'` applies its own stricter gate in `detectPeriod`.)
 */
const MIN_NAMED_CYCLES = 2;

/** Points a straight line needs; below this `trend` is a `level`. */
const MIN_TREND_POINTS = 3;

/** Residuals past this many robust σ are excluded from the trend refit. */
const TRIM_SIGMA = 3;

/**
 * Fit the expectation model to one series. `cycle` resolves its period
 * first — `'auto'` through {@link detectPeriod}'s strength gate, a
 * named or numeric period through the data-sufficiency floor only —
 * and falls back to `level` when no usable period exists, as does
 * `trend` on fewer than {@link MIN_TREND_POINTS} points. The returned
 * `model` tag names what actually ran.
 */
export function fitBaseline(series: BaselineSeries, model: BaselineModel): BaselineFit {
  if ('level' in model) {
    return fitLevel(series);
  }
  if ('trend' in model) {
    return fitTrend(series);
  }
  const period = resolvePeriod(series, model.cycle.period ?? 'auto');
  if (period === null) {
    return fitLevel(series);
  }
  return fitCycle(series, period);
}

function fitLevel({ y }: BaselineSeries): BaselineFit {
  const center = median(y);
  return {
    model: 'level',
    expected: new Float64Array(y.length).fill(center),
    scale: robustScale(y, center),
  };
}

/**
 * A robust straight line: least squares, then one refit with the
 * residuals past {@link TRIM_SIGMA} robust σ excluded, so a transient
 * spike does not tilt the expectation it will be judged against. The
 * reported scale is over every point's residual from the final line.
 */
function fitTrend(series: BaselineSeries): BaselineFit {
  const { x, y } = series;
  const n = y.length;
  if (n < MIN_TREND_POINTS) {
    return fitLevel(series);
  }
  const keep = new Uint8Array(n).fill(1);
  let line = leastSquares(series, keep);
  const residuals = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    residuals[i] = y[i] - line.at(x[i]);
  }
  const center = median(residuals);
  const scale = robustScale(residuals, center);
  if (scale > 0) {
    let kept = 0;
    for (let i = 0; i < n; i += 1) {
      keep[i] = Math.abs(residuals[i] - center) <= TRIM_SIGMA * scale ? 1 : 0;
      kept += keep[i];
    }
    if (kept < n && kept >= MIN_TREND_POINTS) {
      line = leastSquares(series, keep);
    }
  }
  const expected = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    expected[i] = line.at(x[i]);
    residuals[i] = y[i] - expected[i];
  }
  return {
    model: 'trend',
    expected,
    scale: robustScale(residuals, median(residuals)),
  };
}

/** Least-squares line through the points whose `keep` entry is 1. */
function leastSquares({ x, y }: BaselineSeries, keep: Uint8Array): { at: (at: number) => number } {
  // Centered on the kept points' mean x for conditioning: axis values
  // are epoch milliseconds, whose squares overflow double precision.
  let n = 0;
  let meanX = 0;
  let meanY = 0;
  for (let i = 0; i < y.length; i += 1) {
    if (keep[i] === 1) {
      n += 1;
      meanX += x[i];
      meanY += y[i];
    }
  }
  meanX /= n;
  meanY /= n;
  let covXY = 0;
  let varX = 0;
  for (let i = 0; i < y.length; i += 1) {
    if (keep[i] === 1) {
      covXY += (x[i] - meanX) * (y[i] - meanY);
      varX += (x[i] - meanX) ** 2;
    }
  }
  const slope = varX > 0 ? covXY / varX : 0;
  return { at: (at: number) => meanY + slope * (at - meanX) };
}

/**
 * The cycle length in points, or `null` when the series has no usable
 * one — which sends the fit to `level`.
 */
function resolvePeriod({ x, y }: BaselineSeries, spec: BaselineCyclePeriod): number | null {
  const n = y.length;
  if (spec === 'auto') {
    return detectPeriod(y, x)?.period ?? null;
  }
  if (typeof spec === 'number') {
    const period = Math.round(spec);
    return period >= 2 && n >= MIN_NAMED_CYCLES * period ? period : null;
  }
  const step = medianSpacing(x);
  if (!(step > 0)) {
    return null;
  }
  const cycle = WALL_CLOCK_MS[spec];
  const period = Math.round(cycle / step);
  // The cycle has to be a clean multiple of the spacing, or the phase
  // slips a little every cycle and the profile blurs into the mean.
  if (period < 2 || Math.abs(period * step - cycle) > step / 2) {
    return null;
  }
  return n >= MIN_NAMED_CYCLES * period ? period : null;
}

/**
 * Per-phase median profile, phases assigned by position in the sorted
 * series — the same convention the seasonal adjustment in
 * `@expr/changes` uses. An empty phase (periodic gaps) falls back to
 * the series median rather than a fabricated zero.
 */
function fitCycle({ y }: BaselineSeries, period: number): BaselineFit {
  const n = y.length;
  const profile = phaseProfile(y, period, medianInPlace, median(y));

  const expected = new Float64Array(n);
  const residuals = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    expected[i] = profile[i % period];
    residuals[i] = y[i] - expected[i];
  }
  return {
    model: 'cycle',
    expected,
    scale: robustScale(residuals, median(residuals)),
  };
}
