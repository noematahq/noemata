import { describe, expect, it } from 'vitest';
import { plotScaleIntervalWidthMs } from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_scale.ts';

describe('plotScaleIntervalWidthMs', () => {
  it('passes a numeric interval through', () => {
    expect(plotScaleIntervalWidthMs(90_000)).toBe(90_000);
  });

  it('converts every fixed-width keyword', () => {
    expect(
      ['millisecond', 'second', 'minute', 'hour', 'day', 'week'].map(plotScaleIntervalWidthMs),
    ).toEqual([1, 1_000, 60_000, 3_600_000, 86_400_000, 604_800_000]);
  });

  it('has no width for a calendar-variable keyword, so a cell is not squared against one', () => {
    // A month is 28–31 days; sizing a cell by any one of them collapses the
    // chart to a sliver whichever number is picked.
    expect(plotScaleIntervalWidthMs('month')).toBeUndefined();
    expect(plotScaleIntervalWidthMs('year')).toBeUndefined();
  });

  it('has no width for an unset or unrecognised interval', () => {
    expect(plotScaleIntervalWidthMs(undefined)).toBeUndefined();
    expect(plotScaleIntervalWidthMs('fortnight')).toBeUndefined();
  });
});
