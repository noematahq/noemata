import { describe, expect, it } from 'vitest';
import { queryLevelContext } from './query_level_context.ts';

const WINDOW = { start: Date.UTC(2026, 0, 1), end: Date.UTC(2026, 0, 2) };
const ambient = { timezone: 'UTC' as const, timerange: WINDOW, roundTimerange: false };

describe('queryLevelContext', () => {
  it('keeps the comparison only on a level that shifts by previous_period', () => {
    const comparison = { value: -1, unit: 'days' } as const;
    const compared = { ...ambient, timerange: { ...WINDOW, comparison } };
    const shift = { transform: { shift: 'previous_period' } } as const;
    expect({
      query: queryLevelContext('query', {}, compared).timerange,
      shifted: queryLevelContext('query', shift, compared).timerange,
      inherited: queryLevelContext('query', {}, { ...compared, ...shift }).timerange,
      unbound: queryLevelContext(
        'unbound_query',
        { ...shift, window: { start: 0, end: 1000 } },
        compared,
      ).timerange,
    }).toEqual({
      query: WINDOW,
      shifted: { ...WINDOW, comparison },
      inherited: { ...WINDOW, comparison },
      unbound: { start: 0, end: 1000, comparison },
    });
  });

  it('gives a query level the ambient window and an unbound level none', () => {
    expect(queryLevelContext('query', {}, ambient)).toEqual({ timezone: 'UTC', timerange: WINDOW });
    expect(queryLevelContext('unbound_query', {}, ambient)).toEqual({ timezone: 'UTC' });
  });

  it('keeps the selected end of an ambient window for a level that takes it', () => {
    const selectedEnd = WINDOW.end - 5_000;
    expect(queryLevelContext('query', {}, { ...ambient, selectedEnd }).selectedEnd).toBe(
      selectedEnd,
    );
    expect(
      queryLevelContext('unbound_query', {}, { ...ambient, selectedEnd }).selectedEnd,
    ).toBeUndefined();
  });

  it('gives an unbound level its own window and a transform to either', () => {
    const own = { start: 0, end: 1000 };
    expect(queryLevelContext('unbound_query', { window: own }, ambient).timerange).toEqual(own);
    expect(
      queryLevelContext('query', { transform: { shift: 'previous_period' } }, ambient).transform,
    ).toEqual({ shift: 'previous_period' });
  });

  it('requires a window for range and timeseries levels, and buckets a timeseries at high by default', () => {
    expect(() =>
      queryLevelContext('range_query', {}, { ...ambient, timerange: undefined }),
    ).toThrow('@expr/range_query requires TimerangeContext');
    const series = queryLevelContext('timeseries_query', {}, ambient);
    expect(series.resolution).toBe('high');
    expect(series.interval).toBeDefined();
  });

  it('rounds the window to the bucket grid and keeps the selected end', () => {
    const selected = { start: WINDOW.start + 7_000, end: WINDOW.end - 7_000 };
    const context = queryLevelContext(
      'query',
      {},
      { ...ambient, timerange: selected, roundTimerange: true },
    );
    expect(context.timerange!.start).toBeLessThanOrEqual(selected.start);
    expect(context.timerange!.end).toBeGreaterThanOrEqual(selected.end);
    expect(context.selectedEnd).toBe(selected.end);
  });
});
