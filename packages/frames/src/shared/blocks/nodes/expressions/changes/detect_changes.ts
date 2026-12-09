import {
  CHANGE_KINDS,
  type ChangeKind,
} from '@noemata/frames-schema/blocks/nodes/expressions/changes/change_kind.ts';
import { gaussianLinearCost, pelt } from './pelt.ts';
import { deseasonalize, detectPeriod } from './seasonality.ts';
import {
  mean,
  median,
  medianInPlace,
  robustScale,
  sortedMedian,
  studentTTwoSidedP,
  twoSampleKSTest,
  welchPValue,
} from './stat.ts';

/** The kinds the segmentation classifies a boundary as — every persistent kind except the series-level verdict. */
const BOUNDARY_KINDS = ['step', 'trend', 'distribution'] as const;

type ChangeDirection = 'up' | 'down';

type ChangeSeverity = 'info' | 'warning' | 'critical';

export interface DetectedChange {
  /**
   * Position in the series: the changed extremum for a spike/dip, the
   * first point of the new regime for a boundary kind, and the first
   * point of the series for the `non_stationary` verdict, which
   * describes the whole window.
   */
  index: number;
  kind: ChangeKind;
  direction: ChangeDirection;
  /**
   * How large the change is, in units of the series' own standard
   * deviation: the level difference for a step or a transient, the
   * displacement the new slope accumulates over its segment for a
   * trend change, the shift in residual spread for a distribution
   * change, and the drift's largest departure from the best straight
   * line for a `non_stationary` verdict. This measures size rather
   * than statistical evidence, so it stays meaningful on a
   * near-noiseless series where every change is overwhelmingly
   * significant, and it compares across series and change kinds — the
   * internal p-values do neither.
   */
  magnitude: number;
  /** {@link magnitude} banded by {@link severityForMagnitude}, for attention rather than arithmetic. */
  severity: ChangeSeverity;
  /**
   * True when the evidence window is truncated by a series edge — at
   * most `minSegmentSize` points precede or follow the change. Such a
   * change is real in the current window but its kind and scores can
   * still shift as points arrive: a step entering a window first looks
   * like a dip, and a partial bucket at either edge reads as an
   * excursion.
   */
  provisional: boolean;
  /** Level before the change: the local baseline for a spike/dip, the left fit at the boundary otherwise. */
  valueBefore: number;
  /** Level after the change: the excursion value for a spike/dip, the right fit at the boundary otherwise. */
  valueAfter: number;
}

export interface DetectChangesOptions {
  /**
   * Change kinds to look for. Omitted means all of
   * {@link CHANGE_KINDS}; an empty array means none.
   */
  kinds?: readonly ChangeKind[];
  /**
   * Keep changes with `magnitude` at or above this. Default
   * {@link DEFAULT_MIN_MAGNITUDE}. Zero keeps every statistically
   * significant change, however small.
   */
  minMagnitude?: number;
  /** Keep at most this many changes, largest `magnitude` first (floored to an integer). Default: unlimited. */
  maxChanges?: number;
  /** Minimum points per fitted segment (≥ 3). Default 5. */
  minSegmentSize?: number;
  /**
   * Remove a repeating cycle before scanning. `'auto'` (default) finds
   * the dominant period and only adjusts when the cycle explains
   * enough of the variance, `'none'` scans the series as given, and a
   * number is a period in points. Segments are straight lines, so an
   * unremoved cycle is reported as a change at every turn.
   */
  seasonality?: 'auto' | 'none' | number;
}

const MIN_P = 1e-300;

/**
 * Internal significance filter: the classifying test's two-sided
 * p-value, Bonferroni-corrected over candidate locations, must reach
 * this before a change is considered at all. The p-value ranks changes
 * within one series only — the tests differ per kind and the noise
 * scale differs per series — so it gates and is not reported;
 * `magnitude` is the cross-series measure.
 */
const MAX_P_VALUE = 0.05;

/**
 * `magnitude` thresholds for the `warning` and `critical` severity
 * bands; `info` is everything below, from the `minMagnitude` floor up.
 * Anchored where the units have meaning: 1 is the series' own standard
 * deviation — the change is as large as the noise it stands out of —
 * and 3 is the classical three-sigma bar, at which detection power on
 * measured production noise is ~96%.
 */
const SEVERITY_BANDS: readonly [warning: number, critical: number] = [1, 3];

/** The `severity` band for a magnitude: `info` below 1, `warning` from 1, `critical` from 3. */
function severityForMagnitude(magnitude: number): ChangeSeverity {
  if (magnitude >= SEVERITY_BANDS[1]) {
    return 'critical';
  }
  if (magnitude >= SEVERITY_BANDS[0]) {
    return 'warning';
  }
  return 'info';
}

/**
 * Default `minMagnitude`: a change must move the series by at least a
 * fifth of its own standard deviation to be reported.
 *
 * Significance alone does not bound size. A smooth infrastructure
 * counter has almost no point-to-point noise, so a level shift far too
 * small to matter still tests at p ≈ 0 — across a 1173-series
 * production corpus the median reported `step` moved the level
 * by 0.06 standard deviations. This floor drops those without touching
 * changes an operator would call a change; set it to 0 to report every
 * significant change whatever its size.
 */
const DEFAULT_MIN_MAGNITUDE = 0.2;

/** Default for {@link DetectChangesOptions.minSegmentSize}. */
export const DEFAULT_MIN_SEGMENT_SIZE = 5;

/** Floor for robust scale estimates in standardized units, so a locally constant window stays divisible. */
const SCALE_FLOOR = 1e-9;

/** Minimum points per neighboring window for the spike test; an edge event with one window needs twice that. */
const MIN_SIDE = 4;

interface StandardizedSeries {
  /** x mapped to [−1, 1] (or index-based when all x coincide). */
  xs: Float64Array;
  /** y centered and scaled to unit standard deviation. */
  ys: Float64Array;
  yMean: number;
  yScale: number;
}

interface RawChange {
  index: number;
  kind: ChangeKind;
  direction: ChangeDirection;
  pValue: number;
  /** In standardized y units, which are the series' standard deviations. */
  magnitude: number;
  /** In standardized y units. */
  valueBefore: number;
  /** In standardized y units. */
  valueAfter: number;
}

/** Detects spikes, dips, steps, trends, distribution changes, and drift in finite values with ascending `x`. */
export function detectChanges(
  x: ArrayLike<number>,
  y: ArrayLike<number>,
  options: DetectChangesOptions = {},
): DetectedChange[] {
  const n = y.length;
  if (n < 4) {
    return [];
  }
  const kinds = new Set<ChangeKind>(options.kinds ?? CHANGE_KINDS);
  if (kinds.size === 0) {
    return [];
  }
  const minSegmentSize = Math.max(
    3,
    Math.floor(options.minSegmentSize ?? DEFAULT_MIN_SEGMENT_SIZE),
  );

  const standardized = standardize(x, y);
  if (!standardized) {
    return [];
  }
  const { xs, yMean, yScale } = standardized;

  // The cycle comes out before anything else looks at the series: both
  // detectors read a repeating pattern as a run of changes.
  const period = resolvePeriod(standardized.ys, x, options.seasonality);
  const ys = period === null ? standardized.ys : deseasonalize(standardized.ys, period);

  const { events, masked } = scanForSpikes(ys, minSegmentSize, MAX_P_VALUE);

  const changes: RawChange[] = [];
  if (kinds.has('spike') || kinds.has('dip')) {
    for (const event of events) {
      if (kinds.has(event.kind) && event.pValue <= MAX_P_VALUE) {
        changes.push(event);
      }
    }
  }

  // The verdict diagnosis needs every boundary's true classification —
  // a boundary misread as `trend` because `step` was not on the menu
  // would corrupt the all-trend trigger — so it widens the menu and the
  // requested-kinds filter is reapplied afterwards.
  const minMagnitude = Math.max(0, options.minMagnitude ?? DEFAULT_MIN_MAGNITUDE);
  const requestedBoundaryKinds = BOUNDARY_KINDS.filter((kind) => kinds.has(kind));
  const boundaryKinds = new Set<ChangeKind>(
    kinds.has('non_stationary') ? BOUNDARY_KINDS : requestedBoundaryKinds,
  );
  if (boundaryKinds.size > 0) {
    let persistent = scanForBoundaries(xs, masked, n, minSegmentSize, boundaryKinds);
    if (
      kinds.has('non_stationary') &&
      persistent.length >= 2 &&
      persistent.every(
        (change) => change.kind === 'trend' && change.direction === persistent[0].direction,
      )
    ) {
      persistent = [nonStationaryVerdict(xs, masked, persistent)];
    }
    for (const change of persistent) {
      if (kinds.has(change.kind)) {
        changes.push(change);
      }
    }
  }

  // Size filter before the count cap, so `maxChanges` ranks what is
  // left rather than spending its budget on changes about to be dropped.
  const sized = changes.filter((change) => change.magnitude >= minMagnitude);

  const maxChanges =
    options.maxChanges === undefined ? undefined : Math.max(0, Math.floor(options.maxChanges));
  if (maxChanges !== undefined && sized.length > maxChanges) {
    sized.sort((a, b) => b.magnitude - a.magnitude);
    sized.length = maxChanges;
  }
  sized.sort((a, b) => a.index - b.index);

  return sized.map((change) => ({
    index: change.index,
    kind: change.kind,
    direction: change.direction,
    // `ys` was scaled by the series' standard deviation, so a
    // standardized magnitude already reads in those units.
    magnitude: change.magnitude,
    severity: severityForMagnitude(change.magnitude),
    // The verdict describes the whole window, not a point whose
    // evidence a window edge could truncate.
    provisional:
      change.kind !== 'non_stationary' &&
      (change.index <= minSegmentSize || n - change.index <= minSegmentSize),
    valueBefore: change.valueBefore * yScale + yMean,
    valueAfter: change.valueAfter * yScale + yMean,
  }));
}

/**
 * PELT segmentation plus per-boundary classification: the persistent
 * track. Each boundary's p-value is Bonferroni-corrected over the ~n
 * candidate locations it was selected from — on sparse count data this
 * is what separates a real rate change from the extreme run that
 * exists somewhere in any such series — and gated on
 * {@link MAX_P_VALUE}.
 */
function scanForBoundaries(
  xs: Float64Array,
  ys: Float64Array,
  n: number,
  minSegmentSize: number,
  kinds: ReadonlySet<ChangeKind>,
): RawChange[] {
  const varianceFloor = Math.max(robustNoiseVariance(ys) / 2, 1e-9);
  const breaks = pelt(
    { cost: gaussianLinearCost(xs, ys, varianceFloor), penalty: bicPenalty(n) },
    n,
    minSegmentSize,
  );
  const changes: RawChange[] = [];
  const boundaries = [0, ...breaks, n];
  for (let i = 1; i < boundaries.length - 1; i += 1) {
    const classified = classifyBoundary(
      xs,
      ys,
      boundaries[i - 1],
      boundaries[i],
      boundaries[i + 1],
      kinds,
      varianceFloor,
    );
    if (classified === null) {
      continue;
    }
    classified.pValue = Math.min(1, classified.pValue * n);
    if (classified.pValue <= MAX_P_VALUE) {
      changes.push(classified);
    }
  }
  return changes;
}

/** Combines same-direction trend boundaries into one series-level `non_stationary` verdict. */
function nonStationaryVerdict(
  xs: Float64Array,
  ys: Float64Array,
  staircase: readonly RawChange[],
): RawChange {
  const n = ys.length;
  // A one-segment fitSegment is the least-squares line; the variance
  // floor only affects inference, which the verdict does not use.
  const line = fitSegment(xs, ys, 0, n, SCALE_FLOOR);
  const boundaries = [0, ...staircase.map((change) => change.index), n];
  let departure = 0;
  let before = 0;
  let after = 0;
  for (let k = 0; k < boundaries.length - 1; k += 1) {
    const start = boundaries[k];
    const end = boundaries[k + 1];
    const segment = fitSegment(xs, ys, start, end, SCALE_FLOOR);
    for (let i = start; i < end; i += 1) {
      departure = Math.max(departure, Math.abs(segment.predict(xs[i]) - line.predict(xs[i])));
    }
    if (k === 0) {
      before = segment.predict(xs[0]);
    }
    after = segment.predict(xs[n - 1]);
  }
  return {
    index: 0,
    kind: 'non_stationary',
    direction: after >= before ? 'up' : 'down',
    pValue: Math.min(...staircase.map((change) => change.pValue)),
    magnitude: departure,
    valueBefore: before,
    valueAfter: after,
  };
}

/** BIC penalty with four parameters per change: intercept, slope, variance, and the change location itself. */
function bicPenalty(n: number): number {
  return 4 * Math.log(n);
}

/** The cycle length to remove, or `null` to scan the series as given. */
function resolvePeriod(
  ys: Float64Array,
  xs: ArrayLike<number>,
  seasonality: DetectChangesOptions['seasonality'],
): number | null {
  if (seasonality === 'none') {
    return null;
  }
  if (seasonality === undefined || seasonality === 'auto') {
    return detectPeriod(ys, xs)?.period ?? null;
  }
  const period = Math.floor(seasonality);
  // A period no window holds several of cannot be estimated from the
  // window, and subtracting a profile built from one or two cycles
  // removes the signal along with the season.
  return period >= 2 && ys.length >= 4 * period ? period : null;
}

/**
 * Center/scale the series so every downstream sum of squares stays at
 * O(1) magnitude — epoch-millisecond x values and counter-sized y
 * values would otherwise push the prefix sums past float64 integer
 * precision. All tests are affine-invariant, so p-values are
 * unaffected; the reported levels are mapped back at the end. Returns
 * `null` for a constant series (no change to find).
 */
function standardize(x: ArrayLike<number>, y: ArrayLike<number>): StandardizedSeries | null {
  const n = y.length;
  let yMean = 0;
  let m2 = 0;
  for (let i = 0; i < n; i += 1) {
    const delta = y[i] - yMean;
    yMean += delta / (i + 1);
    m2 += delta * (y[i] - yMean);
  }
  const variance = m2 / n;
  if (!(variance > 0)) {
    return null;
  }
  const yScale = Math.sqrt(variance);
  const ys = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    ys[i] = (y[i] - yMean) / yScale;
  }

  const xs = new Float64Array(n);
  const span = x[n - 1] - x[0];
  if (span > 0) {
    const xMid = (x[0] + x[n - 1]) / 2;
    for (let i = 0; i < n; i += 1) {
      xs[i] = ((x[i] - xMid) * 2) / span;
    }
  } else {
    for (let i = 0; i < n; i += 1) {
      xs[i] = ((i - (n - 1) / 2) * 2) / Math.max(n - 1, 1);
    }
  }
  return { xs, ys, yMean, yScale };
}

/**
 * Robust estimate of the series' point-to-point noise variance, from
 * the MAD of first differences (σ̂ = 1.4826·MAD(Δy)/√2). Level shifts
 * and spikes contribute a handful of outlier differences that the
 * median ignores; a steady trend only offsets the differences, which
 * centering removes. On quantized data over half the differences tie
 * at one value and the MAD collapses; the mean absolute deviation
 * (1.2533 for normal consistency) still sees the spread.
 */
function robustNoiseVariance(ys: Float64Array): number {
  const diffs = new Float64Array(ys.length - 1);
  for (let i = 1; i < ys.length; i += 1) {
    diffs[i - 1] = ys[i] - ys[i - 1];
  }
  const center = median(diffs);
  const spreads = new Float64Array(diffs.length);
  for (let i = 0; i < diffs.length; i += 1) {
    spreads[i] = Math.abs(diffs[i] - center);
  }
  // Reuse `diffs` for the median calculation and keep `spreads` in series
  // order for the mean fallback.
  diffs.set(spreads);
  let scale = 1.4826 * medianInPlace(diffs);
  if (scale === 0) {
    scale = 1.2533 * mean(spreads);
  }
  scale /= Math.SQRT2;
  return scale * scale;
}

/**
 * Degrees of freedom to test a MAD-based z-score against: the MAD's
 * asymptotic efficiency at the normal is ~37%, so a scale estimated
 * from `m` points is only as steady as a standard deviation on
 * `0.37·m` — testing at the nominal df reads estimator noise as
 * multiple-σ evidence.
 */
function madEffectiveDF(m: number): number {
  return Math.max(3, 0.37 * m);
}

interface SpikeScan {
  events: RawChange[];
  /** Copy of the input with accepted spike runs replaced by their local baseline. */
  masked: Float64Array;
}

/**
 * Hampel-style scan for transient excursions. Candidate points stand
 * out from a centered rolling median; candidate runs are then re-tested
 * against the windows strictly before and after the run, and must
 * deviate in the same direction from both — the edge of a level shift
 * is extreme against one side only, and is left for the segmentation
 * to explain. p-values use a Student t tail on the window's degrees of
 * freedom: the scale is *estimated* from a couple of dozen points, and
 * a normal tail treats it as known — small-sample MAD noise then turns
 * ordinary noise points into "10σ" events.
 */
function scanForSpikes(ys: Float64Array, minSegmentSize: number, maxPValue: number): SpikeScan {
  const n = ys.length;
  const masked = Float64Array.from(ys);
  const events: RawChange[] = [];
  const halfWidth = Math.max(10, 2 * minSegmentSize);
  const maxWidth = Math.max(1, minSegmentSize - 1);

  const deviation = new Float64Array(n);
  const candidate = new Uint8Array(n);
  // Scratch buffers reused across the rolling windows — one for the
  // window values, one for their absolute deviations — sorted in place
  // with the comparator-free typed sort. A fresh copy per point (via
  // `median`/`robustScale`) measures ~6x slower over a long series.
  // Only the windows a series edge clips need a shorter view.
  const windowValues = new Float64Array(2 * halfWidth + 1);
  const windowSpreads = new Float64Array(2 * halfWidth + 1);
  for (let i = 0; i < n; i += 1) {
    const start = Math.max(0, i - halfWidth);
    const end = Math.min(n, i + halfWidth + 1);
    const length = end - start;
    const full = length === windowValues.length;
    const values = full ? windowValues : windowValues.subarray(0, length);
    for (let k = 0; k < length; k += 1) {
      values[k] = ys[start + k];
    }
    values.sort();
    const center = sortedMedian(values);
    const spreads = full ? windowSpreads : windowSpreads.subarray(0, length);
    for (let k = 0; k < length; k += 1) {
      spreads[k] = Math.abs(values[k] - center);
    }
    spreads.sort();
    const scale = Math.max(1.4826 * sortedMedian(spreads), SCALE_FLOOR);
    deviation[i] = ys[i] - center;
    const z = Math.abs(deviation[i]) / scale;
    // Generous candidacy (Bonferroni p ≤ 0.5); the two-sided window
    // test below decides.
    if (n * studentTTwoSidedP(z, madEffectiveDF(length)) <= 0.5) {
      candidate[i] = 1;
    }
  }

  // Rarity reference for the veto in evaluateSpikeRun: every
  // deviation magnitude, ascending.
  const magnitudes = Float64Array.from(deviation, Math.abs);
  magnitudes.sort();

  let runStart = -1;
  for (let i = 0; i <= n; i += 1) {
    const inRun =
      i < n &&
      candidate[i] === 1 &&
      (runStart === -1 || Math.sign(deviation[i]) === Math.sign(deviation[runStart]));
    if (inRun) {
      if (runStart === -1) {
        runStart = i;
      }
      continue;
    }
    if (runStart !== -1) {
      const runEnd = i - 1;
      const event = evaluateSpikeRun(
        ys,
        deviation,
        magnitudes,
        runStart,
        runEnd,
        halfWidth,
        maxWidth,
      );
      if (event) {
        events.push(event);
        if (event.pValue <= maxPValue) {
          for (let j = runStart; j <= runEnd; j += 1) {
            masked[j] = event.valueBefore;
          }
        }
      }
      runStart = -1;
      // The current index may itself start the next run (opposite sign).
      if (i < n && candidate[i] === 1) {
        runStart = i;
      }
    }
  }

  return { events, masked };
}

/** First index in ascending `sorted` whose value is >= `value`. */
function lowerBound(sorted: Float64Array, value: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < value) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/** A window `[start, end)` beside a spike run, with its median and the run extremum's deviation from it. */
interface SpikeSide {
  start: number;
  end: number;
  center: number;
  deviation: number;
}

/** The window `[start, end)` of `ys` as a {@link SpikeSide}, or `null` below {@link MIN_SIDE} points. */
function spikeSide(ys: Float64Array, start: number, end: number, value: number): SpikeSide | null {
  if (end - start < MIN_SIDE) {
    return null;
  }
  const center = median(ys.subarray(start, end));
  return { start, end, center, deviation: value - center };
}

function evaluateSpikeRun(
  ys: Float64Array,
  deviation: Float64Array,
  magnitudes: Float64Array,
  runStart: number,
  runEnd: number,
  halfWidth: number,
  maxWidth: number,
): RawChange | null {
  const n = ys.length;
  if (runEnd - runStart + 1 > maxWidth) {
    return null;
  }
  let extremum = runStart;
  for (let i = runStart + 1; i <= runEnd; i += 1) {
    if (Math.abs(deviation[i]) > Math.abs(deviation[extremum])) {
      extremum = i;
    }
  }
  const value = ys[extremum];

  // Rarity veto: an excursion whose magnitude recurs across the series
  // beyond what a couple of transient events could produce is a
  // property of the value distribution — the recurring nonzero values
  // of a sparse or quantized count series — not an outlier, however
  // many robust σ it spans against a collapsed local scale.
  const rarityThreshold = 0.9 * Math.abs(deviation[extremum]);
  let comparable = magnitudes.length - lowerBound(magnitudes, rarityThreshold);
  for (let i = runStart; i <= runEnd; i += 1) {
    if (Math.abs(deviation[i]) >= rarityThreshold) {
      comparable -= 1;
    }
  }
  if (comparable > 2 * maxWidth) {
    return null;
  }

  const left = spikeSide(ys, Math.max(0, runStart - halfWidth), runStart, value);
  const right = spikeSide(ys, runEnd + 1, Math.min(n, runEnd + 1 + halfWidth), value);
  const sides = [left, right].filter((side) => side !== null);
  if (sides.length === 0 || (sides.length === 1 && sides[0].end - sides[0].start < 2 * MIN_SIDE)) {
    return null;
  }
  if (sides.length === 2 && Math.sign(sides[0].deviation) !== Math.sign(sides[1].deviation)) {
    return null;
  }
  if (sides.length === 1) {
    // One-sided evaluation happens only against a series edge. The few
    // points between the run and that edge must themselves sit near the
    // surviving side's baseline — a short new regime ending the window
    // otherwise reads as a transient that "returned", which is false,
    // and masking it would hide the level shift from the segmentation.
    const [gapStart, gapEnd] =
      left === null
        ? [Math.max(0, runStart - halfWidth), runStart]
        : [runEnd + 1, Math.min(n, runEnd + 1 + halfWidth)];
    for (let i = gapStart; i < gapEnd; i += 1) {
      if (Math.abs(ys[i] - sides[0].center) >= 0.5 * Math.abs(sides[0].deviation)) {
        return null;
      }
    }
  }
  // One scale pooled across both windows: twice the points makes the
  // MAD estimate materially steadier than either window alone. On
  // quantized windows the MAD collapses; fall back to the mean
  // absolute deviation before the last-resort floor.
  const pooled = new Float64Array(sides.reduce((total, side) => total + side.end - side.start, 0));
  let pooledLength = 0;
  let pooledSum = 0;
  for (const side of sides) {
    for (let i = side.start; i < side.end; i += 1) {
      pooled[pooledLength] = Math.abs(ys[i] - side.center);
      pooledSum += pooled[pooledLength];
      pooledLength += 1;
    }
  }
  let scale = 1.4826 * medianInPlace(pooled);
  if (scale === 0) {
    scale = 1.2533 * (pooledSum / pooledLength);
  }
  scale = Math.max(scale, SCALE_FLOOR);
  let nearest = Infinity;
  let centerSum = 0;
  for (const side of sides) {
    nearest = Math.min(nearest, Math.abs(side.deviation));
    centerSum += side.center;
  }
  const z = nearest / scale;
  const baseline = centerSum / sides.length;
  const pValue = Math.min(
    1,
    Math.max(n * studentTTwoSidedP(z, madEffectiveDF(pooledLength)), MIN_P),
  );
  const up = sides[0].deviation > 0;
  return {
    index: extremum,
    kind: up ? 'spike' : 'dip',
    direction: up ? 'up' : 'down',
    pValue,
    magnitude: Math.abs(value - baseline),
    valueBefore: baseline,
    valueAfter: value,
  };
}

interface SegmentFit {
  df: number;
  slope: number;
  hasSlope: boolean;
  /** Variance of the slope estimate; meaningful only when `hasSlope`. */
  slopeVariance: number;
  predict(at: number): number;
  predictVariance(at: number): number;
  residuals: Float64Array;
}

function fitSegment(
  xs: Float64Array,
  ys: Float64Array,
  start: number,
  end: number,
  varianceFloor: number,
): SegmentFit {
  const n = end - start;
  let xMean = 0;
  let yMean = 0;
  for (let i = start; i < end; i += 1) {
    xMean += xs[i];
    yMean += ys[i];
  }
  xMean /= n;
  yMean /= n;
  let cxx = 0;
  let cyy = 0;
  let cxy = 0;
  for (let i = start; i < end; i += 1) {
    const dx = xs[i] - xMean;
    const dy = ys[i] - yMean;
    cxx += dx * dx;
    cyy += dy * dy;
    cxy += dx * dy;
  }
  const hasSlope = n >= 3 && cxx > 1e-12;
  const slope = hasSlope ? cxy / cxx : 0;
  const rss = Math.max(0, cyy - (hasSlope ? (cxy * cxy) / cxx : 0));
  const df = n - (hasSlope ? 2 : 1);
  // Floored by the segmentation's own noise model: a segment a line
  // fits exactly (an atom run in count data) would otherwise claim
  // zero uncertainty and turn any level difference into certainty.
  const sigma2 = Math.max(df > 0 ? rss / df : 0, varianceFloor);
  const residuals = new Float64Array(n);
  for (let i = start; i < end; i += 1) {
    residuals[i - start] = ys[i] - (yMean + slope * (xs[i] - xMean));
  }
  return {
    df,
    slope,
    hasSlope,
    slopeVariance: hasSlope && df > 0 ? sigma2 / cxx : 0,
    predict: (at) => yMean + slope * (at - xMean),
    predictVariance: (at) =>
      sigma2 * (1 / n + (hasSlope ? ((at - xMean) * (at - xMean)) / cxx : 0)),
    residuals,
  };
}

/**
 * Classify one PELT boundary by comparing the segments on either side,
 * returning the most significant enabled explanation (ties resolved
 * step > trend > distribution, the most specific first).
 */
function classifyBoundary(
  xs: Float64Array,
  ys: Float64Array,
  start: number,
  boundary: number,
  end: number,
  kinds: ReadonlySet<ChangeKind>,
  varianceFloor: number,
): RawChange | null {
  const left = fitSegment(xs, ys, start, boundary, varianceFloor);
  const right = fitSegment(xs, ys, boundary, end, varianceFloor);
  const xStar = (xs[boundary - 1] + xs[boundary]) / 2;
  const before = left.predict(xStar);
  const after = right.predict(xStar);

  const candidates: RawChange[] = [];
  if (kinds.has('step')) {
    const pValue = welchPValue(
      after - before,
      left.predictVariance(xStar),
      left.df,
      right.predictVariance(xStar),
      right.df,
    );
    candidates.push({
      index: boundary,
      kind: 'step',
      direction: after >= before ? 'up' : 'down',
      pValue,
      magnitude: Math.abs(after - before),
      valueBefore: before,
      valueAfter: after,
    });
  }
  if (kinds.has('trend') && left.hasSlope && right.hasSlope) {
    const pValue = welchPValue(
      right.slope - left.slope,
      left.slopeVariance,
      left.df,
      right.slopeVariance,
      right.df,
    );
    candidates.push({
      index: boundary,
      kind: 'trend',
      direction: right.slope >= left.slope ? 'up' : 'down',
      pValue,
      // A trend change leaves the level continuous, so its size is how far
      // the new slope carries the series from the old one by the end of the
      // segment it governs.
      magnitude: Math.abs((right.slope - left.slope) * (xs[end - 1] - xStar)),
      valueBefore: before,
      valueAfter: after,
    });
  }
  if (kinds.has('distribution')) {
    const pValue = distributionChangeP(left.residuals, right.residuals);
    const scaleLeft = robustScale(left.residuals, median(left.residuals));
    const scaleRight = robustScale(right.residuals, median(right.residuals));
    candidates.push({
      index: boundary,
      kind: 'distribution',
      direction: scaleRight >= scaleLeft ? 'up' : 'down',
      pValue,
      // The level is continuous here too; what moved is the spread.
      magnitude: Math.abs(scaleRight - scaleLeft),
      valueBefore: before,
      valueAfter: after,
    });
  }

  let best: RawChange | null = null;
  for (const candidate of candidates) {
    if (best === null || candidate.pValue < best.pValue) {
      best = candidate;
    }
  }
  return best;
}

/**
 * Brown–Forsythe (Levene-with-medians) test on the residual scales,
 * paired with a two-sample Kolmogorov–Smirnov test for shape changes
 * the scale test cannot see; Bonferroni-corrected for taking the
 * smaller of the two. A side whose residuals are majority-constant (a
 * run of identical counts — the deviation median is exactly 0) makes
 * both tests meaningless: the spread test reads the atom as zero
 * within-group variance, and the KS asymptotics assume continuity —
 * each turns quantization into overwhelming evidence, so the
 * distribution hypothesis is untestable there.
 */
function distributionChangeP(left: Float64Array, right: Float64Array): number {
  const spreadLeft = absoluteDeviations(left);
  const spreadRight = absoluteDeviations(right);
  if (
    spreadLeft.length < 2 ||
    spreadRight.length < 2 ||
    median(spreadLeft) === 0 ||
    median(spreadRight) === 0
  ) {
    return 1;
  }
  const ks = twoSampleKSTest(left, right);
  const brownForsythe = welchPValue(
    mean(spreadRight) - mean(spreadLeft),
    sampleVariance(spreadLeft) / spreadLeft.length,
    spreadLeft.length - 1,
    sampleVariance(spreadRight) / spreadRight.length,
    spreadRight.length - 1,
  );
  return Math.min(1, 2 * Math.min(brownForsythe, ks));
}

function absoluteDeviations(values: Float64Array): Float64Array {
  const center = median(values);
  return values.map((value) => Math.abs(value - center));
}

function sampleVariance(values: Float64Array): number {
  if (values.length < 2) {
    return 0;
  }
  const center = mean(values);
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += (values[i] - center) * (values[i] - center);
  }
  return sum / (values.length - 1);
}
