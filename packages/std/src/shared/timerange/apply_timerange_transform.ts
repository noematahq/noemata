import type { AbsoluteTimerange, TimerangeTransform } from './timerange_types.ts';
import { intervalToMs } from './timerange_utils.ts';

/**
 * Apply a {@link TimerangeTransform} to an absolute timerange. The result has
 * no `comparison`.
 *
 * - `shift` moves the window by the given interval (positive = forward).
 *   `previous_period` moves it by the timerange's `comparison`; without a
 *   comparison the result is the empty window at `start`, so the query reads
 *   no rows.
 * - `expand` grows it symmetrically on both sides
 * - `window` replaces it with the window of that width ending at its end
 */
export function applyTimerangeTransform(
  timerange: AbsoluteTimerange,
  transform: TimerangeTransform,
): AbsoluteTimerange {
  if ('shift' in transform) {
    const shift = transform.shift === 'previous_period' ? timerange.comparison : transform.shift;
    if (shift === undefined) {
      return { start: timerange.start, end: timerange.start };
    }
    const deltaMs = intervalToMs(shift);
    return {
      start: timerange.start + deltaMs,
      end: timerange.end + deltaMs,
    };
  }
  if ('window' in transform) {
    return {
      start: timerange.end - intervalToMs(transform.window),
      end: timerange.end,
    };
  }
  const deltaMs = intervalToMs(transform.expand);
  return {
    start: timerange.start - deltaMs,
    end: timerange.end + deltaMs,
  };
}
