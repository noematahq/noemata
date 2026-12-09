/**
 * PELT — Pruned Exact Linear Time change point segmentation
 * (Killick, Fearnhead & Eckley 2012, JASA 107:1590–1598). Minimizes
 * the total per-segment cost plus a per-change penalty exactly, with
 * the candidate pruning that makes the expected runtime linear when
 * change points grow with series length.
 */

export interface SegmentCostModel {
  /** Cost of fitting one segment over rows `[start, end)`. */
  cost(start: number, end: number): number;
  /**
   * Penalty added per change point (per extra segment). Clamped to
   * `>= 0`: a negative penalty rewards the incumbent argmin into the
   * pruning inequality and collapses the recursion.
   */
  penalty: number;
}

/**
 * Optimal segmentation of `[0, length)` under `model`. Returns the
 * start index of every segment after the first — i.e. the change
 * point positions — in ascending order; empty when one segment is
 * cheapest.
 *
 * The pruning inequality assumes the cost is subadditive
 * (`cost(s,t) + cost(t,u) <= cost(s,u)`), which holds for the additive
 * variance floor {@link gaussianLinearCost} applies; a hard `max`
 * clamp there would break it and occasionally prune the optimum.
 */
export function pelt(model: SegmentCostModel, length: number, minSegmentSize: number): number[] {
  if (length < 2 * minSegmentSize) {
    return [];
  }
  const { cost } = model;
  const penalty = Math.max(model.penalty, 0);
  const best = new Float64Array(length + 1).fill(Infinity);
  best[0] = -penalty;
  const previous = new Int32Array(length + 1);
  // Every `end` joins the candidates once, so `length + 1` slots hold them all.
  const candidates = new Int32Array(length + 1);
  let candidateCount = 1;
  // A start failing the pruning inequality at round `t` is dominated by
  // `t` — but only where `t` can itself start a segment, i.e. from
  // round `t + minSegmentSize` on. Removal is therefore scheduled, not
  // immediate: dropping at `t` loses starts the rounds in between still
  // need, and returns provably suboptimal segmentations.
  const removeAt = new Float64Array(length + 1).fill(Infinity);

  for (let end = minSegmentSize; end <= length; end += 1) {
    let bestTotal = Infinity;
    let bestStart = 0;
    let write = 0;
    for (let i = 0; i < candidateCount; i += 1) {
      const start = candidates[i];
      if (removeAt[start] <= end) {
        continue;
      }
      candidates[write] = start;
      write += 1;
      if (end - start < minSegmentSize) {
        continue;
      }
      const total = best[start] + cost(start, end) + penalty;
      if (total < bestTotal) {
        bestTotal = total;
        bestStart = start;
      }
      if (total - penalty > bestTotal && removeAt[start] === Infinity) {
        removeAt[start] = end + minSegmentSize;
      }
    }
    best[end] = bestTotal;
    previous[end] = bestStart;
    candidates[write] = end;
    candidateCount = write + 1;
  }

  const changePoints: number[] = [];
  let at = length;
  while (at > 0) {
    const start = previous[at];
    if (start > 0) {
      changePoints.push(start);
    }
    at = start;
  }
  return changePoints.reverse();
}

/**
 * Gaussian segment cost with a per-segment linear mean and free
 * variance: `n·ln(RSS/n + varianceFloor)`, where RSS is the residual
 * sum of squares of the segment's least-squares line. One cost detects
 * the three persistent change families at once — a level shift and a
 * slope knee both reduce RSS, and a variance change reduces
 * Σ nᵢ·ln σ̂ᵢ².
 *
 * O(1) per evaluation via prefix sums; callers must pass data already
 * standardized to O(1) magnitude (see `detectChangePoints`) so the
 * squared sums stay well inside float64 integer precision.
 *
 * `varianceFloor` (> 0) acts as an always-present measurement-noise
 * variance under the log. Without it the free-variance model rewards
 * short segments whose line happens to overfit — σ̂² collapses, the
 * log term plummets, and the segmentation invents boundaries around
 * noise. Added rather than clamped so the cost stays subadditive,
 * which {@link pelt}'s pruning requires for exactness.
 */
export function gaussianLinearCost(
  x: ArrayLike<number>,
  y: ArrayLike<number>,
  varianceFloor: number,
): (start: number, end: number) => number {
  const n = x.length;
  const sumX = new Float64Array(n + 1);
  const sumY = new Float64Array(n + 1);
  const sumXX = new Float64Array(n + 1);
  const sumYY = new Float64Array(n + 1);
  const sumXY = new Float64Array(n + 1);
  for (let i = 0; i < n; i += 1) {
    sumX[i + 1] = sumX[i] + x[i];
    sumY[i + 1] = sumY[i] + y[i];
    sumXX[i + 1] = sumXX[i] + x[i] * x[i];
    sumYY[i + 1] = sumYY[i] + y[i] * y[i];
    sumXY[i + 1] = sumXY[i] + x[i] * y[i];
  }
  // pelt evaluates every candidate against one `end` before moving on,
  // so the five end-side prefix loads are memoized per `end` — worth
  // ~20% of the whole segmentation on a long weakly-pruned series.
  let memoEnd = -1;
  let endX = 0;
  let endY = 0;
  let endXX = 0;
  let endYY = 0;
  let endXY = 0;
  return (start, end) => {
    if (end !== memoEnd) {
      memoEnd = end;
      endX = sumX[end];
      endY = sumY[end];
      endXX = sumXX[end];
      endYY = sumYY[end];
      endXY = sumXY[end];
    }
    const m = end - start;
    const sx = endX - sumX[start];
    const sy = endY - sumY[start];
    const cxx = endXX - sumXX[start] - (sx * sx) / m;
    const cyy = endYY - sumYY[start] - (sy * sy) / m;
    const cxy = endXY - sumXY[start] - (sx * sy) / m;
    let rss = cxx > 1e-12 ? cyy - (cxy * cxy) / cxx : cyy;
    if (rss < 0) {
      rss = 0;
    }
    return m * Math.log(rss / m + varianceFloor);
  };
}
