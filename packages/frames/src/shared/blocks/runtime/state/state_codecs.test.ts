import { describe, expect, it } from 'vitest';
import type { RelativeTimerange } from '@noemata/std/timerange/timerange_types.ts';
import { resolveRelativeTimerange } from '@noemata/std/timerange/timerange_utils.ts';
import {
  composeSlotName,
  identityStateCodec,
  resolveStateCodec,
  timerangeStateCodec,
} from './state_codecs.ts';

describe('composeSlotName', () => {
  it('maps a single slot to the key', () => {
    expect(composeSlotName('theme', '')).toBe('theme');
  });

  it('throws when a single slot has no key', () => {
    expect(() => composeSlotName(undefined, '')).toThrow();
  });

  it('emits bare sub-names for the primary (keyless) multi-slot instance', () => {
    expect(composeSlotName(undefined, 'from')).toBe('from');
  });

  it('prefixes sub-names with the key for secondary instances', () => {
    expect(composeSlotName('bg', 'from')).toBe('bg.from');
  });
});

describe('resolveStateCodec', () => {
  it('defaults to the identity codec', () => {
    expect(resolveStateCodec(undefined, resolveRelativeTimerange)).toBe(identityStateCodec);
    expect(identityStateCodec.encode('x', undefined)).toEqual({ '': 'x' });
    expect(identityStateCodec.decode({ '': 'x' }, undefined)).toBe('x');
  });

  it('resolves the timerange codec by name, decoding relative bounds through the resolver', () => {
    const codec = resolveStateCodec('timerange', (from, to) => ({ start: 1, end: 2, from, to }));
    expect(codec.subnames).toEqual(timerangeStateCodec.subnames);
    expect(codec.decode({ from: 'now-15m', to: 'now' }, undefined)).toEqual({
      start: 1,
      end: 2,
      from: { value: -15, unit: 'minutes' },
      to: 'now',
    });
    expect(codec.decode({ from: '1000000', to: '2000000' }, undefined)).toEqual({
      start: 1_000_000,
      end: 2_000_000,
    });
  });
});

describe('timerangeStateCodec', () => {
  it('round-trips the comparison offset through the compare slot', () => {
    const codec = resolveStateCodec('timerange', (from, to) => ({ start: 1, end: 2, from, to }));
    const range: RelativeTimerange = {
      start: 1,
      end: 2,
      from: { value: -1, unit: 'hours' },
      to: 'now',
      comparison: { value: -1, unit: 'days' },
    };
    const slots = codec.encode(range, undefined);
    expect(slots).toEqual({ from: 'now-1h', to: 'now', compare: '-1d' });
    expect(codec.decode(slots, undefined)).toEqual(range);
  });

  it('falls back to the default comparison and encodes off against it', () => {
    const day = { value: -1, unit: 'days' } as const;
    const fallback = { start: 0, end: 3_600_000, comparison: day };
    expect({
      absent: timerangeStateCodec.decode({ from: '1000', to: '2000' }, fallback),
      adapted: timerangeStateCodec.decode({ from: '0', to: String(7 * 86_400_000) }, fallback),
      off: timerangeStateCodec.decode({ from: '1000', to: '2000', compare: 'off' }, fallback),
      encodedOff: timerangeStateCodec.encode({ start: 1000, end: 2000 }, fallback).compare,
      encodedWithoutFallback: timerangeStateCodec.encode({ start: 1000, end: 2000 }, undefined)
        .compare,
    }).toEqual({
      absent: { start: 1000, end: 2000, comparison: day },
      adapted: { start: 0, end: 7 * 86_400_000, comparison: { value: -1, unit: 'weeks' } },
      off: { start: 1000, end: 2000 },
      encodedOff: 'off',
      encodedWithoutFallback: undefined,
    });
  });

  it('decodes a range without a valid compare slot without a comparison', () => {
    expect(
      timerangeStateCodec.decode({ from: '1000', to: '2000', compare: 'soon' }, undefined),
    ).toEqual({
      start: 1000,
      end: 2000,
    });
  });

  it('encodes a relative range as readable from / to bounds', () => {
    const range: RelativeTimerange = {
      start: 0,
      end: 0,
      from: { value: -15, unit: 'minutes' },
      to: 'now',
    };
    expect(timerangeStateCodec.encode(range, undefined)).toEqual({ from: 'now-15m', to: 'now' });
  });

  it('decodes relative bounds, re-resolving start / end against now', () => {
    const before = Date.now();
    const decoded = timerangeStateCodec.decode({ from: 'now-15m', to: 'now' }, undefined);
    const after = Date.now();

    expect(decoded).toMatchObject({ from: { value: -15, unit: 'minutes' }, to: 'now' });
    // `end` is "now", `start` is 15 minutes earlier — re-resolved live.
    expect(decoded!.end).toBeGreaterThanOrEqual(before);
    expect(decoded!.end).toBeLessThanOrEqual(after);
    expect(decoded!.end - (decoded as RelativeTimerange).start).toBe(15 * 60 * 1000);
  });

  it('round-trips absolute ranges through ISO timestamps', () => {
    const encoded = timerangeStateCodec.encode({ start: 1_000_000, end: 2_000_000 }, undefined);
    expect(encoded).toEqual({
      from: new Date(1_000_000).toISOString(),
      to: new Date(2_000_000).toISOString(),
    });
    expect(timerangeStateCodec.decode(encoded, undefined)).toEqual({
      start: 1_000_000,
      end: 2_000_000,
    });
  });

  it('returns undefined when a bound is absent', () => {
    expect(
      timerangeStateCodec.decode({ from: 'now-15m', to: undefined }, undefined),
    ).toBeUndefined();
  });

  it('decodes epoch-ms bounds, as strings or numbers', () => {
    const range = { start: 1_781_200_800_000, end: 1_781_204_400_000 };
    expect(
      timerangeStateCodec.decode({ from: '1781200800000', to: '1781204400000' }, undefined),
    ).toEqual(range);
    expect(timerangeStateCodec.decode({ from: range.start, to: range.end }, undefined)).toEqual(
      range,
    );
  });

  it('reads short digit strings as epoch ms, not as years', () => {
    // `Date.parse('2026')` is the year 2026 and `Date.parse('0')` the year
    // 2000; in a `from` / `to` slot a bare integer is always epoch ms.
    expect(timerangeStateCodec.decode({ from: '0', to: '2026' }, undefined)).toEqual({
      start: 0,
      end: 2026,
    });
  });

  it('decodes negative epoch ms (instants before 1970)', () => {
    expect(timerangeStateCodec.decode({ from: '-86400000', to: '0' }, undefined)).toEqual({
      start: -86_400_000,
      end: 0,
    });
  });

  it('leaves bounds beyond the representable Date range unresolved', () => {
    expect(
      timerangeStateCodec.decode({ from: '1', to: '99999999999999999999' }, undefined),
    ).toBeUndefined();
  });

  it('leaves numeric bounds beyond the Date range unresolved, alone or beside a relative bound', () => {
    expect(
      [
        { from: 1e20, to: 'now' },
        { from: 'now-1h', to: -1e20 },
        { from: Number.POSITIVE_INFINITY, to: 'now' },
        { from: Number.NaN, to: 'now' },
        { from: 1e20, to: 1_781_204_400_000 },
      ].map((slots) => timerangeStateCodec.decode(slots, undefined)),
    ).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it('still decodes ISO bounds', () => {
    expect(
      timerangeStateCodec.decode(
        {
          from: '2026-06-12T10:00:00.000Z',
          to: '2026-06-12T11:00:00.000Z',
        },
        undefined,
      ),
    ).toEqual({ start: 1_781_258_400_000, end: 1_781_262_000_000 });
  });
});
