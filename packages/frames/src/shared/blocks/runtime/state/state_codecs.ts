import type {
  AbsoluteTimerange,
  RelativeTimerange,
  TimeBound,
  Timerange,
} from '@noemata/std/timerange/timerange_types.ts';
import {
  parseIsoInstant,
  resolveRelativeTimerange,
  wholeTimeInterval,
} from '@noemata/std/timerange/timerange_utils.ts';
import { formatTimeBound, parseTimeBound } from '@noemata/std/timerange/timerange_url_format.ts';
import { formatTimeInterval } from '@noemata/std/resolution.ts';
import {
  carryComparison,
  parseComparison,
  withComparison,
} from '@noemata/std/timerange/timerange_comparison.ts';

/**
 * Maps a state value to / from a set of medium slots, addressed by
 * *relative* sub-name. Single-slot codecs use the empty sub-name `''`
 * (the value occupies one slot named by `key`). Multi-slot codecs (e.g.
 * a timerange's `from` / `to`) spread across named sub-slots, which the
 * compiler composes with `key` via {@link composeSlotName}.
 *
 * Slot *values* are structured — the medium owns serialization — except
 * where a codec deliberately emits a readable string (the timerange
 * codec writes `now-15m`).
 */
export interface StateCodec<T = unknown> {
  /** Relative slot sub-names this codec occupies. */
  readonly subnames: readonly string[];
  /**
   * Encode a value to slots, keyed by sub-name. `undefined` clears a slot.
   * `fallback` is the binding's default value, which a decode of an absent
   * slot falls back to; `undefined` when the binding has no default.
   */
  encode(value: T, fallback: T | undefined): Record<string, unknown>;
  /** Decode slots (keyed by sub-name) back to a value, or `undefined`. */
  decode(slots: Record<string, unknown>, fallback: T | undefined): T | undefined;
}

/**
 * Codec identifiers. `json` is the explicit name for the default single-slot
 * passthrough (an opaque value in one key); `timerange` is the multi-slot,
 * self-validating range codec.
 */
export type StateCodecName = 'json' | 'timerange';

const SINGLE: readonly string[] = [''];

/**
 * Compose the full medium slot name from a declaration `key` and a codec
 * sub-name.
 *
 * - Single-slot codecs (`subname === ''`) map directly to `key`.
 * - Multi-slot codecs prefix with `key` when present (`bg.from`), or emit
 *   the bare sub-name when `key` is absent — designating the single
 *   *primary* instance (`from`).
 */
export function composeSlotName(key: string | undefined, subname: string): string {
  if (subname === '') {
    if (key === undefined || key === '') {
      throw new Error('A single-slot state codec requires a key.');
    }
    return key;
  }
  return key ? `${key}.${subname}` : subname;
}

/** Passthrough codec: the value occupies one slot named by `key`. */
export const identityStateCodec: StateCodec = {
  subnames: SINGLE,
  encode(value) {
    return { '': value };
  },
  decode(slots) {
    return slots[''];
  },
};

/** A bare integer string, read as epoch milliseconds. */
const EPOCH_MS_PATTERN = /^-?\d+$/;

/** Largest instant a `Date` can represent (±100,000,000 days from the epoch). */
const MAX_DATE_MS = 8.64e15;

/**
 * Returns `epochMs` when it is finite and within `Date`'s range; otherwise
 * returns `undefined` so the timerange decoder can use its fallback.
 */
function inDateRange(epochMs: number): number | undefined {
  return Number.isFinite(epochMs) && Math.abs(epochMs) <= MAX_DATE_MS ? epochMs : undefined;
}

/**
 * Resolve an absolute instant from a slot value.
 *
 * Bare integer strings are epoch milliseconds — the Grafana / Kibana URL
 * convention (`?from=1781200800000`). They must be matched before
 * `Date.parse`, which reads short digit strings as years (`'2026'` → the year
 * 2026, `'0'` → the year 2000) and rejects longer ones outright.
 */
function toMs(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return inDateRange(value);
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  if (EPOCH_MS_PATTERN.test(value)) {
    return inDateRange(Number(value));
  }
  // An ISO bound resolves as an authored one does: a timezone-less datetime is UTC.
  const iso = parseIsoInstant(value);
  if (iso !== undefined) {
    return iso;
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** An instant as the ISO form of a {@link TimeBound}. */
function instantBound(ms: number | undefined): TimeBound | undefined {
  return ms === undefined ? undefined : new Date(ms).toISOString();
}

/** Explicitly clears an inherited comparison in the URL. */
export const COMPARE_OFF = 'off';

/**
 * Encodes a {@link Timerange} in `from` and `to` slots, with its optional
 * comparison offset in `compare` (for example, `-1w`). Relative ranges use
 * date-math values such as `now-15m` and are resolved on decode with the
 * supplied resolver. Absolute ranges use ISO timestamps. A relative bound and
 * an ISO instant decode as a relative range. Without a `compare` slot, the
 * decoded range uses the fallback comparison, adjusted by `carryComparison`.
 * A range without a comparison encodes `compare=off` when the fallback has one.
 *
 * Decoding also accepts epoch milliseconds (`?from=1781200800000`) so
 * hand-written and tool-generated links follow the Grafana / Kibana
 * convention.
 */
function createTimerangeStateCodec(
  resolveRelative: (from: TimeBound, to: TimeBound) => RelativeTimerange,
): StateCodec<Timerange> {
  const decodeWindow = (fromRaw: unknown, toRaw: unknown): Timerange | undefined => {
    if (fromRaw === undefined || toRaw === undefined) {
      return undefined;
    }
    const fromBound = parseTimeBound(String(fromRaw));
    const toBound = parseTimeBound(String(toRaw));
    if (fromBound !== undefined && toBound !== undefined) {
      return resolveRelative(fromBound, toBound);
    }
    const start = toMs(fromRaw);
    const end = toMs(toRaw);
    if (fromBound === undefined && toBound === undefined) {
      return start !== undefined && end !== undefined
        ? ({ start, end } satisfies AbsoluteTimerange)
        : undefined;
    }
    // One relative bound and one instant, as a default such as
    // `{ from: '2026-12-01T00:00:00Z' }` (ending `now`) encodes.
    const from = fromBound ?? instantBound(start);
    const to = toBound ?? instantBound(end);
    return from !== undefined && to !== undefined ? resolveRelative(from, to) : undefined;
  };
  return {
    subnames: ['from', 'to', 'compare'],
    encode(value, fallback) {
      if (value === null || typeof value !== 'object') {
        return { from: undefined, to: undefined, compare: undefined };
      }
      const compare =
        value.comparison !== undefined
          ? formatTimeInterval(wholeTimeInterval(value.comparison))
          : fallback?.comparison !== undefined
            ? COMPARE_OFF
            : undefined;
      if ('from' in value && 'to' in value) {
        const relative = value as RelativeTimerange;
        return { from: formatTimeBound(relative.from), to: formatTimeBound(relative.to), compare };
      }
      return {
        from: new Date(value.start).toISOString(),
        to: new Date(value.end).toISOString(),
        compare,
      };
    },
    decode(slots, fallback) {
      const window = decodeWindow(slots['from'], slots['to']);
      if (window === undefined) {
        return undefined;
      }
      const compare = slots['compare'];
      return compare === undefined
        ? carryComparison(window, fallback)
        : withComparison(window, parseComparison(String(compare)));
    },
  };
}

/** The timerange codec that resolves relative ranges against the current time. */
export const timerangeStateCodec: StateCodec<Timerange> =
  createTimerangeStateCodec(resolveRelativeTimerange);

/**
 * Resolve a codec by name; defaults to the single-slot identity codec.
 *
 * @param resolveRelative How the `timerange` codec resolves relative bounds on decode.
 */
export function resolveStateCodec(
  name: StateCodecName | undefined,
  resolveRelative: (from: TimeBound, to: TimeBound) => RelativeTimerange,
): StateCodec {
  return name === 'timerange'
    ? (createTimerangeStateCodec(resolveRelative) as StateCodec)
    : identityStateCodec;
}
