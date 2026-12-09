/**
 * Caps detector history at the validation limit, rounded to whole intervals
 * and floored at `minimumBuckets`.
 */
export function detectionLookbackMs(
  historyMs: number,
  lookbackLimitMs: number | null,
  intervalMs: number,
  minimumBuckets: number,
): number {
  if (lookbackLimitMs === null) {
    return historyMs;
  }
  const limitMs = Math.max(lookbackLimitMs, minimumBuckets * intervalMs);
  return Math.floor(Math.min(historyMs, limitMs) / intervalMs) * intervalMs;
}
