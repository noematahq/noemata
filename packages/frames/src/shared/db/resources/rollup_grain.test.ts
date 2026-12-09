import { describe, expect, it } from 'vitest';
import { cascadeGrainRefusal, grainDivides, parseRollupGrain } from './rollup_grain.ts';

describe('parseRollupGrain', () => {
  it('accepts ladder steps and widths that divide every coarser step', () => {
    expect(
      Object.fromEntries(
        ['1m', '2m', '6h', '1d', '2d', '250ms', '3m', '90m', '3d', '7d', 'week'].map((grain) => [
          grain,
          parseRollupGrain(grain),
        ]),
      ),
    ).toEqual({
      '1m': { grain: { value: 1, unit: 'minutes' }, grainMs: 60_000 },
      '2m': { grain: { value: 2, unit: 'minutes' }, grainMs: 120_000 },
      '6h': { grain: { value: 6, unit: 'hours' }, grainMs: 21_600_000 },
      '1d': { grain: { value: 1, unit: 'days' }, grainMs: 86_400_000 },
      '2d': { grain: { value: 2, unit: 'days' }, grainMs: 172_800_000 },
      '250ms': { grain: { value: 250, unit: 'milliseconds' }, grainMs: 250 },
      '3m': { refused: 'grain "3m" does not divide the 5 minutes bucket' },
      '90m': { refused: 'grain "90m" does not divide the 2 hours bucket' },
      '3d': { refused: 'grain "3d" does not divide the 1 weeks bucket' },
      '7d': { refused: 'grain "7d" does not divide the 2 weeks bucket' },
      week: { refused: 'grain "week" is not a duration such as "1m" or "1h"' },
    });
  });
});

describe('grainDivides', () => {
  it('follows how each bucket unit aligns in UTC', () => {
    const HOUR = 3_600_000;
    expect({
      minuteIntoTenMinutes: grainDivides(60_000, { value: 10, unit: 'minutes' }),
      fiveMinutesIntoTwo: grainDivides(300_000, { value: 2, unit: 'minutes' }),
      hourIntoFiveHours: grainDivides(HOUR, { value: 5, unit: 'hours' }),
      twoHoursIntoFiveHours: grainDivides(2 * HOUR, { value: 5, unit: 'hours' }),
      dayIntoWeek: grainDivides(24 * HOUR, { value: 1, unit: 'weeks' }),
      twoDaysIntoWeek: grainDivides(48 * HOUR, { value: 1, unit: 'weeks' }),
      hourIntoMonth: grainDivides(HOUR, { value: 1, unit: 'months' }),
    }).toEqual({
      minuteIntoTenMinutes: true,
      fiveMinutesIntoTwo: false,
      hourIntoFiveHours: true,
      twoHoursIntoFiveHours: false,
      dayIntoWeek: true,
      twoDaysIntoWeek: false,
      hourIntoMonth: true,
    });
  });
});

describe('cascadeGrainRefusal', () => {
  it('accepts a coarser multiple of the source grain only', () => {
    expect([
      cascadeGrainRefusal(3_600_000, 60_000),
      cascadeGrainRefusal(60_000, 60_000),
      cascadeGrainRefusal(420_000, 300_000),
    ]).toEqual([
      undefined,
      "grain of 60000 ms is not a coarser multiple of the source rollup's 60000 ms",
      "grain of 420000 ms is not a coarser multiple of the source rollup's 300000 ms",
    ]);
  });
});
