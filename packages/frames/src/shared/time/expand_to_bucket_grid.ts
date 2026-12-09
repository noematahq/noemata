import { ceilToGrid, floorToGrid } from '@noemata/std/timerange/time_grid.ts';
import type { AbsoluteTimerange, Timezone } from '@noemata/std/timerange/timerange_types.ts';
import { getBucketSize } from '@noemata/std/timerange/timerange_utils.ts';

/**
 * Expand `[start, end)` to the grid of its own high-resolution bucket width:
 * `start` moves down and `end` moves up to the nearest bucket boundary, so the
 * window never loses data.
 *
 * Two loads of one relative range that fall inside the same grid step then
 * execute byte-identical SQL, which is what a result cache keys on, and every
 * high-resolution bucket of the window is complete. The step follows the length
 * of the range (15 minutes → 10 seconds, 24 hours → 15 minutes).
 *
 * An empty or inverted range is returned unchanged.
 */
export function expandToBucketGrid<T extends AbsoluteTimerange>(
  timerange: T,
  timezone: Timezone,
): T {
  const { start, end } = timerange;
  if (end <= start) {
    return timerange;
  }
  const step = getBucketSize(start, end, 'high');
  return {
    ...timerange,
    start: floorToGrid(start, step, timezone),
    end: ceilToGrid(end, step, timezone),
  };
}
