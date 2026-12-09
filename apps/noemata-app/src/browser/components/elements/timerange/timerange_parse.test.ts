import { describe, expect, test } from 'vitest';
import { formatDate } from './timerange_format.ts';
import { parseTimeInput, parseTimeRangeInput } from './timerange_parse.ts';

// Thirty minutes into 2026 UTC. A host behind UTC reads this instant as
// December 31st and a host ahead of UTC reads a later hour, so the pinned
// expectations below hold only for a UTC reading — and being constants, they
// say the same thing on every host.
const JUST_INTO_2026_UTC = Date.UTC(2026, 0, 1, 0, 30);

describe('parseTimeInput', () => {
  test('reads an unzoned wall clock as UTC', () => {
    expect(parseTimeInput('Jan 1, 2026 00:30')?.getTime()).toBe(JUST_INTO_2026_UTC);
  });

  test('round-trips what the picker renders', () => {
    // The picker's inputs show `formatDate(draft.start)` and parse whatever the
    // user leaves there, so the pair has to compose back to the same instant.
    expect(parseTimeInput(formatDate(JUST_INTO_2026_UTC))?.getTime()).toBe(JUST_INTO_2026_UTC);
  });

  test('keeps a zone the text names', () => {
    expect(parseTimeInput('2026-01-01T02:30:00+02:00')?.getTime()).toBe(JUST_INTO_2026_UTC);
  });

  test('returns null for text that names no time', () => {
    expect(parseTimeInput('not a date')).toBeNull();
  });
});

describe('parseTimeRangeInput', () => {
  test('reads both bounds as UTC', () => {
    const parsed = parseTimeRangeInput('Jan 1, 2026 00:30 to Jan 1, 2026 12:30');
    expect(parsed?.start.getTime()).toBe(JUST_INTO_2026_UTC);
    expect(parsed?.end?.getTime()).toBe(Date.UTC(2026, 0, 1, 12, 30));
  });

  test('leaves end null when the text names one instant', () => {
    const parsed = parseTimeRangeInput('Jan 1, 2026 00:30');
    expect(parsed?.start.getTime()).toBe(JUST_INTO_2026_UTC);
    expect(parsed?.end).toBeNull();
  });
});
