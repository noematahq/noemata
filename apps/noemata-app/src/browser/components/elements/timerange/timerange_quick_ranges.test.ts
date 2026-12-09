import { describe, expect, test } from 'vitest';
import { resolveTimeBound } from '@noemata/std/timerange/timerange_utils.ts';
import { formatTimeBound, parseTimeBound } from '@noemata/std/timerange/timerange_url_format.ts';
import { defaultQuickRanges } from './timerange_quick_ranges.ts';

// A Thursday afternoon, so the day, the ISO week (Monday the 12th), and the
// month all start at a different instant from `now`. Every expectation is the
// UTC reading of this instant, so the file says the same thing on every host.
const NOW = Date.UTC(2026, 0, 15, 15, 45, 30, 123);

const range = (label: string) => {
  const found = defaultQuickRanges.find((entry) => entry.label === label);
  if (found === undefined) {
    throw new Error(`no quick range labelled ${label}`);
  }
  return found;
};

const windowOf = (label: string) => {
  const { from, to } = range(label);
  return { start: resolveTimeBound(from, NOW), end: resolveTimeBound(to, NOW) };
};

const iso = ({ start, end }: { start: number; end: number }) => ({
  start: new Date(start).toISOString(),
  end: new Date(end).toISOString(),
});

describe('quick ranges', () => {
  test('the calendar ranges start where the label says, in UTC', () => {
    expect({
      Today: iso(windowOf('Today')),
      Yesterday: iso(windowOf('Yesterday')),
      'This week': iso(windowOf('This week')),
      'This month': iso(windowOf('This month')),
    }).toEqual({
      Today: { start: '2026-01-15T00:00:00.000Z', end: '2026-01-15T15:45:30.123Z' },
      Yesterday: { start: '2026-01-14T00:00:00.000Z', end: '2026-01-15T00:00:00.000Z' },
      // The ISO week starts on Monday — the same anchor `toStartOfInterval` and
      // the client's bucket grid use, so a weekly window lands on bucket edges.
      'This week': { start: '2026-01-12T00:00:00.000Z', end: '2026-01-15T15:45:30.123Z' },
      'This month': { start: '2026-01-01T00:00:00.000Z', end: '2026-01-15T15:45:30.123Z' },
    });
  });

  test('the relative ranges are plain offsets from now, with no rounding', () => {
    expect({
      'Last 15 minutes': iso(windowOf('Last 15 minutes')),
      'Last 7 days': iso(windowOf('Last 7 days')),
    }).toEqual({
      'Last 15 minutes': { start: '2026-01-15T15:30:30.123Z', end: '2026-01-15T15:45:30.123Z' },
      'Last 7 days': { start: '2026-01-08T15:45:30.123Z', end: '2026-01-15T15:45:30.123Z' },
    });
  });

  test('every range survives the URL round trip as the same window', () => {
    // The picker resolves the authored bounds; a reload resolves whatever the
    // URL kept of them. The two have to agree, or a restored window silently
    // means something other than the label the picker still shows for it.
    for (const { label, from, to } of defaultQuickRanges) {
      const restored = {
        from: parseTimeBound(formatTimeBound(from)),
        to: parseTimeBound(formatTimeBound(to)),
      };
      expect(restored.from, `${label} from`).toBeDefined();
      expect(restored.to, `${label} to`).toBeDefined();
      expect(
        {
          start: resolveTimeBound(restored.from!, NOW),
          end: resolveTimeBound(restored.to!, NOW),
        },
        label,
      ).toEqual(windowOf(label));
    }
  });

  test('no range reaches into the future', () => {
    for (const { label } of defaultQuickRanges) {
      const { start, end } = windowOf(label);
      expect(end, `${label} end`).toBeLessThanOrEqual(NOW);
      expect(start, `${label} start`).toBeLessThan(end);
    }
  });
});
