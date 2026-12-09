import { describe, expect, test } from 'vitest';
import { timelineTicks, timelineTimeFormatter } from './timeline_time.ts';

const T0 = new Date('2026-08-21T14:00:00Z').getTime();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe('timelineTicks', () => {
  test('picks a round step and starts on a step boundary', () => {
    const ticks = timelineTicks({ start: T0 + 7 * MINUTE, end: T0 + 187 * MINUTE }, 6);
    expect(ticks.map((tick) => tick.label)).toEqual([
      '14:30',
      '15:00',
      '15:30',
      '16:00',
      '16:30',
      '17:00',
    ]);
  });

  test('labels UTC midnights with the day', () => {
    const ticks = timelineTicks({ start: T0, end: T0 + DAY }, 4);
    expect(ticks.map((tick) => tick.label)).toEqual(['18:00', 'Aug 22', '06:00', '12:00']);
  });

  test('returns nothing for a degenerate domain', () => {
    expect(timelineTicks({ start: T0, end: T0 }, 4)).toEqual([]);
  });
});

describe('timelineTimeFormatter', () => {
  test('uses clock time within a day and adds the day across days', () => {
    expect(timelineTimeFormatter(3 * HOUR)(T0)).toBe('14:00');
    expect(timelineTimeFormatter(3 * DAY)(T0)).toBe('Aug 21 · 14:00');
  });
});
