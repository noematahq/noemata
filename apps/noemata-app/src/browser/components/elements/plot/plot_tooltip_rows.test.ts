import { describe, expect, test } from 'vitest';
import { selectTooltipRows, type TooltipCandidateRow } from './plot_tooltip_rows.ts';

describe('selectTooltipRows', () => {
  const row = (
    label: string,
    position: number,
    value: number | null,
    hovered = false,
  ): TooltipCandidateRow => ({ key: label, label, position, value, hovered });

  test('drops empty bands, keeps axis order', () => {
    const { shown, hidden } = selectTooltipRows(
      [row('30s', 0, null), row('3s', 1, 4), row('300ms', 2, null), row('30ms', 3, 12)],
      8,
    );
    expect(shown.map((r) => r.label)).toEqual(['3s', '30ms']);
    expect(hidden).toBe(0);
  });

  test('keeps an empty band when the pointer is on it', () => {
    const { shown } = selectTooltipRows([row('3s', 1, 4), row('300ms', 2, null, true)], 8);
    expect(shown.map((r) => r.label)).toEqual(['3s', '300ms']);
  });

  test('caps at topN by measure, then re-sorts into axis order', () => {
    const { shown, hidden } = selectTooltipRows(
      [row('a', 0, 1), row('b', 1, 9), row('c', 2, 5), row('d', 3, 7)],
      2,
    );
    expect(shown.map((r) => r.label)).toEqual(['b', 'd']);
    expect(hidden).toBe(2);
  });

  test('a topN of zero shows nothing, hovered band included', () => {
    const { shown, hidden } = selectTooltipRows([row('a', 0, 1, true), row('b', 1, 9)], 0);
    expect(shown).toEqual([]);
    expect(hidden).toBe(2);
  });

  test('the hovered band survives the cap, displacing the weakest kept row', () => {
    const { shown, hidden } = selectTooltipRows(
      [row('a', 0, 1, true), row('b', 1, 9), row('c', 2, 5), row('d', 3, 7)],
      2,
    );
    expect(shown.map((r) => r.label)).toEqual(['a', 'b']);
    expect(hidden).toBe(2);
  });
});
