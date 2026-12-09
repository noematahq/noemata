import { describe, expect, test } from 'vitest';
import {
  buildTimelineItems,
  computeTimelineDomain,
  normalizeTimelineSeverity,
  timelineExtent,
  timelineRows,
} from './timeline_items.ts';

const T0 = new Date('2026-08-21T14:00:00Z').getTime();
const MINUTE = 60_000;

describe('normalizeTimelineSeverity', () => {
  test('passes vocabulary readings and falls back otherwise', () => {
    expect(normalizeTimelineSeverity('critical', 'neutral')).toBe('critical');
    expect(normalizeTimelineSeverity('ok', 'neutral')).toBe('ok');
    // Source vocabularies are mapped in the query, not here.
    expect(normalizeTimelineSeverity('error', 'neutral')).toBe('neutral');
    expect(normalizeTimelineSeverity(null, 'critical')).toBe('critical');
  });
});

describe('buildTimelineItems', () => {
  test('maps rows to items, sorted by time', () => {
    const items = buildTimelineItems(
      [
        { ts: T0 + 30 * MINUTE, name: 'Error burst', level: 'critical' },
        { ts: new Date(T0).toISOString(), name: 'Deploy v2.14.2', level: 'neutral' },
      ],
      { x1: 'ts', label: 'name', severity: 'level' },
    );
    expect(items).toEqual([
      { index: 1, t: T0, label: 'Deploy v2.14.2', severity: 'neutral' },
      { index: 0, t: T0 + 30 * MINUTE, label: 'Error burst', severity: 'critical' },
    ]);
  });

  test('defaults severity to neutral when unauthored', () => {
    const [item] = buildTimelineItems([{ ts: T0, name: 'Event' }], { x1: 'ts', label: 'name' });
    expect(item.severity).toBe('neutral');
  });

  test('omits authored-but-empty optional readings', () => {
    const [item] = buildTimelineItems(
      [{ ts: T0, name: 'Event', note: '', from: '1.2%', to: '9.1%' }],
      { x1: 'ts', label: 'name', detail: 'note', before: 'from', after: 'to' },
    );
    expect(item).toEqual({
      index: 0,
      t: T0,
      label: 'Event',
      severity: 'neutral',
      before: '1.2%',
      after: '9.1%',
    });
  });

  test('carries the transition, and drops an empty one', () => {
    const items = buildTimelineItems(
      [
        { ts: T0, name: 'Fire', kind: 'fired' },
        { ts: T0 + 1, name: 'Change', kind: '' },
      ],
      { x1: 'ts', label: 'name', transition: 'kind' },
    );
    expect(items.map((item) => item.transition)).toEqual(['fired', undefined]);
  });

  test('refuses a channel that names no column, instead of rendering a blank panel', () => {
    expect(() =>
      buildTimelineItems([{ ts: T0, name: 'Event' }], { x1: 'timestamp', label: 'name' }),
    ).toThrow(/names no column "timestamp"/);
    expect(() =>
      buildTimelineItems([{ ts: T0, name: 'Event' }], {
        x1: 'ts',
        label: 'name',
        severity: 'level',
      }),
    ).toThrow(/names no column "level"/);
  });
});

describe('buildTimelineItems windows', () => {
  test('reads x2 only on window rows, keeping a null end open', () => {
    const items = buildTimelineItems(
      [
        { ts: T0, name: 'fired', resolved: T0 + 28 * MINUTE, is_window: true },
        { ts: T0 + MINUTE, name: 'escalated', resolved: T0 + 28 * MINUTE, is_window: 0 },
        { ts: T0 + 40 * MINUTE, name: 'still firing', resolved: null, is_window: 1 },
      ],
      { x1: 'ts', x2: 'resolved', window: 'is_window', label: 'name' },
    );
    expect(items.map(({ label, window }) => ({ label, window }))).toEqual([
      { label: 'fired', window: { end: T0 + 28 * MINUTE } },
      { label: 'escalated', window: undefined },
      { label: 'still firing', window: { end: null } },
    ]);
  });
});

describe('fy rows', () => {
  const rows = [
    { ts: T0, name: 'config', kind: 'Changes' },
    { ts: T0 + MINUTE, name: 'latency', kind: 'Alerts' },
    { ts: T0 + 2 * MINUTE, name: 'advice', kind: 'Recommendations' },
  ];

  test('the rows are the distinct readings sorted, or the authored domain', () => {
    expect(timelineRows(rows, 'kind', undefined)).toEqual(['Alerts', 'Changes', 'Recommendations']);
    expect(timelineRows(rows, 'kind', ['Changes', 'Alerts', 'Deploys'])).toEqual([
      'Changes',
      'Alerts',
      'Deploys',
    ]);
    expect(() => timelineRows(rows, 'typo', undefined)).toThrow('fy channel names no column');
    // Numeric readings sort numerically, as `@block/plot` sorts its `fy` rows.
    expect(timelineRows([{ n: 10 }, { n: 2 }, { n: 10 }], 'n', undefined)).toEqual(['2', '10']);
  });

  test('an item carries the index of its row, and a reading outside the rows is omitted', () => {
    const items = buildTimelineItems(rows, {
      x1: 'ts',
      label: 'name',
      fy: { column: 'kind', rows: ['Alerts', 'Changes'] },
    });
    expect(items).toEqual([
      { index: 0, t: T0, label: 'config', severity: 'neutral', row: 1 },
      { index: 1, t: T0 + MINUTE, label: 'latency', severity: 'neutral', row: 0 },
    ]);
  });
});

describe('timelineExtent and computeTimelineDomain', () => {
  test('pads the data extent, with a floor for degenerate spans', () => {
    const items = (ts: number[]) =>
      ts.map((t, index) => ({
        index,
        t,
        label: 'a',
        severity: 'neutral' as const,
      }));
    const wide = computeTimelineDomain(timelineExtent(items([T0, T0 + 1000 * MINUTE])));
    expect(wide.start).toBe(T0 - 20 * MINUTE);
    expect(wide.end).toBe(T0 + 1020 * MINUTE);
    const single = computeTimelineDomain(timelineExtent(items([T0])));
    expect(single).toEqual({ start: T0 - MINUTE, end: T0 + MINUTE });
    expect(computeTimelineDomain(null)).toEqual({ start: 0, end: 1 });
  });

  test('spans event moments and closed window ends, skipping open ends', () => {
    const extent = timelineExtent([
      { index: 0, t: T0 - 2 * MINUTE, label: 'a', severity: 'neutral', window: { end: null } },
      { index: 1, t: T0, label: 'b', severity: 'neutral', window: { end: T0 + 5 * MINUTE } },
    ]);
    expect(extent).toEqual({ min: T0 - 2 * MINUTE, max: T0 + 5 * MINUTE });
  });
});
