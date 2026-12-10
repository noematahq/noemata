import type { TimeBound } from './timerange_types.ts';
import { wholeTimeInterval } from './timerange_utils.ts';
import {
  DATE_MATH_PATTERN,
  SUFFIX_TO_UNIT,
  TIME_UNIT_SUFFIXES,
  UNIT_TO_SUFFIX,
} from './timerange_types.ts';

/**
 * Compact, URL-friendly grammar for a {@link TimeBound}, in the familiar
 * `now` / `now-15m` / `now+1h` style (Grafana / Kibana convention).
 */
const BOUND_PATTERN = new RegExp(`^now(?:([+-])(\\d+)(${TIME_UNIT_SUFFIXES}))?$`);

/** Format a {@link TimeBound} as a compact URL string (`now`, `now-15m`). */
export function formatTimeBound(bound: TimeBound): string {
  // String bounds (date math / ISO) are already in their canonical form.
  if (typeof bound === 'string') {
    return bound;
  }
  if (bound.value === 0) {
    return 'now';
  }
  // The grammar takes whole magnitudes only, so `-0.5h` is written `now-30m`.
  const { value, unit } = wholeTimeInterval(bound);
  const sign = value < 0 ? '-' : '+';
  return `now${sign}${Math.abs(value)}${UNIT_TO_SUFFIX[unit]}`;
}

/**
 * Parse a compact URL string into a relative {@link TimeBound}, the inverse of
 * {@link formatTimeBound} for the `now`-based forms. The single-term `now±Nunit`
 * shape is canonicalized to a {@link TimeInterval}; richer date math (multi-term
 * or `/unit` rounding, e.g. `now-1d/d`) is itself a `TimeBound` and is returned
 * verbatim. Returns `undefined` for anything else — including ISO timestamps,
 * which the codec decodes as absolute instants, not relative bounds.
 */
export function parseTimeBound(value: string): TimeBound | undefined {
  const match = BOUND_PATTERN.exec(value);
  if (match) {
    const [, sign, magnitude, suffix] = match;
    if (sign === undefined) {
      return 'now';
    }
    const unit = SUFFIX_TO_UNIT[suffix];
    const value_ = (sign === '-' ? -1 : 1) * Number(magnitude);
    return { value: value_, unit };
  }
  return DATE_MATH_PATTERN.test(value) ? value : undefined;
}
