/**
 * How a colour channel's values scale: `numeric` ramps over them (a continuous
 * or binned scale), `categorical` gives each distinct value its own colour.
 * Inferred once in the reducer so every renderer downstream agrees.
 */
export type ColorChannelKind = 'numeric' | 'categorical';

/**
 * Infer a channel's kind from its readings: numeric when every non-null value
 * is a number (and at least one exists), categorical otherwise — including the
 * all-null column, which has nothing to ramp over.
 */
export function inferColorChannelKind(values: Iterable<unknown>): ColorChannelKind {
  let sawNumber = false;
  for (const value of values) {
    if (value === null || value === undefined) {
      continue;
    }
    if (typeof value === 'number' || typeof value === 'bigint') {
      sawNumber = true;
      continue;
    }
    return 'categorical';
  }
  return sawNumber ? 'numeric' : 'categorical';
}
