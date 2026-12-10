import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExprTimerangeInput } from '@noemata/frames-schema/blocks/nodes/expressions/timerange/timerange_schema.ts';
import { intervalToMs, resolveRelativeTimerange } from '@noemata/std/timerange/timerange_utils.ts';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import { withComparison } from '@noemata/std/timerange/timerange_comparison.ts';
import { timerangeStateCodec } from '../runtime/state/state_codecs.ts';
import { BUILTIN_DEFAULT_TIMERANGE, shownTimerangeParams } from './seed_timerange.ts';

describe('shownTimerangeParams', () => {
  const routeDefault = { from: 'now-24h', comparison: { value: -1, unit: 'days' as const } };

  it('encodes the window shown by the route', () => {
    expect({
      route_default: shownTimerangeParams({}, routeDefault),
      interval_bounds: shownTimerangeParams(
        {},
        { from: { value: -4, unit: 'hours' }, to: { value: 0, unit: 'minutes' } },
      ),
      builtin: shownTimerangeParams({}, BUILTIN_DEFAULT_TIMERANGE),
      url_window: shownTimerangeParams({ from: 'now-7d', to: 'now' }, routeDefault),
      url_comparison_off: shownTimerangeParams(
        { from: 'now-7d', to: 'now', compare: 'off' },
        routeDefault,
      ),
      url_comparison_off_without_default: shownTimerangeParams(
        { from: 'now-1h', to: 'now', compare: 'off' },
        { from: 'now-1h' },
      ),
      epoch_bounds: shownTimerangeParams(
        { from: '1781200800000', to: '1781204400000' },
        routeDefault,
      ),
      lone_bound: shownTimerangeParams({ from: 'now-7d' }, routeDefault),
      unparseable_bound: shownTimerangeParams({ from: 'garbage', to: 'now' }, routeDefault),
    }).toEqual({
      route_default: { from: 'now-24h', to: 'now', compare: '-1d' },
      interval_bounds: { from: 'now-4h', to: 'now', compare: 'off' },
      builtin: { from: 'now-15m', to: 'now', compare: 'off' },
      url_window: { from: 'now-7d', to: 'now', compare: '-1w' },
      url_comparison_off: { from: 'now-7d', to: 'now', compare: 'off' },
      url_comparison_off_without_default: { from: 'now-1h', to: 'now', compare: 'off' },
      epoch_bounds: {
        from: '2026-06-11T18:00:00.000Z',
        to: '2026-06-11T19:00:00.000Z',
        compare: '-1d',
      },
      lone_bound: { from: 'now-24h', to: 'now', compare: '-1d' },
      unparseable_bound: { from: 'now-24h', to: 'now', compare: '-1d' },
    });
  });

  describe('round trip', () => {
    const NOW = Date.parse('2026-12-10T12:00:00.000Z');

    beforeEach(() => {
      vi.useFakeTimers({ now: NOW });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    function resolved({ from, to = 'now', comparison }: ExprTimerangeInput) {
      return withComparison(resolveRelativeTimerange(from, to), comparison);
    }

    /** The window, with the comparison offset in milliseconds (`-1d` equals `-24h`). */
    function serializeWindow({ start, end, comparison }: Timerange) {
      return { start, end, comparison_ms: comparison && intervalToMs(comparison) };
    }

    /**
     * The window and comparison a linked route shows when its default is
     * `{ from: 'now-1h', comparison: -1w }`, given the params of a link from a
     * route with `sourceDefault` and no range in its URL.
     */
    function linkedWindow(sourceDefault: ExprTimerangeInput) {
      const target = resolved({ from: 'now-1h', comparison: { value: -1, unit: 'weeks' } });
      const decoded = timerangeStateCodec.decode(shownTimerangeParams({}, sourceDefault), target);
      return decoded && serializeWindow(decoded);
    }

    it.each<[string, ExprTimerangeInput]>([
      ['date math with a comparison', { from: 'now-24h', comparison: { value: -1, unit: 'days' } }],
      ['date math without a comparison', { from: 'now-24h' }],
      ['rounded date math', { from: 'now-1d/d', to: 'now/d' }],
      ['intervals', { from: { value: -4, unit: 'hours' }, to: { value: 0, unit: 'minutes' } }],
      ['a fractional interval', { from: { value: -0.5, unit: 'hours' } }],
      ['an instant to now', { from: '2026-12-01T00:00:00.000Z' }],
      ['a timezone-less instant to now', { from: '2026-12-01T06:00:00' }],
      ['a date to an interval', { from: '2026-12-01', to: { value: -1, unit: 'hours' } }],
      ['two instants', { from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z' }],
      ['a fractional comparison', { from: 'now-24h', comparison: { value: -0.5, unit: 'days' } }],
    ])('opens the linked route on the window of %s', (_, sourceDefault) => {
      expect(linkedWindow(sourceDefault)).toEqual(serializeWindow(resolved(sourceDefault)));
    });
  });
});
