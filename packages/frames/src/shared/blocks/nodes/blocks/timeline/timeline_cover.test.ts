import { describe, expect, test } from 'vitest';
import { buildTimelineChips, buildTimelineLabels } from './timeline_cover.ts';
import { buildTimelineItems } from './timeline_items.ts';

const T0 = new Date('2026-08-21T14:00:00Z').getTime();
const MINUTE = 60_000;

const events = [
  { ts: T0, rule: 'a', id: 1n, level: 'warning' },
  { ts: T0 + MINUTE, rule: 'a', id: 2n, level: 'critical' },
  { ts: T0 + 2 * MINUTE, rule: null, id: 3n, level: 'info' },
];
const items = buildTimelineItems(events, { x1: 'ts', label: 'rule', severity: 'level' });

describe('buildTimelineChips', () => {
  test('matches a numeric key across bigint and number, and never matches a null key', () => {
    const chips = buildTimelineChips(
      [
        { name: 'first', id: 1 },
        { name: 'none', id: null },
      ],
      events,
      items,
      { label: 'name', on: [['id', 'id']] },
    );
    expect(chips).toEqual([
      { index: 0, label: 'first', severity: 'warning', events: [0] },
      { index: 1, label: 'none', severity: 'neutral', events: [] },
    ]);
  });

  test('reads the chip severity column over the covered peak when authored', () => {
    const [chip] = buildTimelineChips([{ rule: 'a', level: 'info' }], events, items, {
      label: 'rule',
      severity: 'level',
      on: [['rule', 'rule']],
    });
    expect(chip.severity).toBe('info');
    expect(chip.events).toEqual([0, 1]);
  });
});

describe('buildTimelineLabels', () => {
  test('without `on`, a pipelined label covers every event in its span', () => {
    const [label] = buildTimelineLabels(
      [{ text: 'burst', start: T0 + MINUTE, end: T0 + 2 * MINUTE }],
      events,
      items,
      { text: 'text', cover: { on: null, x1: 'start', x2: 'end' } },
    );
    expect(label).toEqual({
      index: 0,
      t: T0 + MINUTE,
      text: 'burst',
      severity: 'critical',
      events: [1, 2],
    });
  });

  test('reads a fixed side and leaves any other reading free', () => {
    const labels = buildTimelineLabels(
      [
        { text: 'up', side: 'above' },
        { text: 'down', side: 'below' },
        { text: 'free', side: 'left' },
      ],
      events,
      items,
      { text: 'text', side: 'side', cover: 'self' },
    );
    expect(labels.map((label) => [label.text, label.side])).toEqual([
      ['up', 'above'],
      ['down', 'below'],
      ['free', undefined],
    ]);
  });

  test('skips a pipelined label with no moment and no covered event', () => {
    const labels = buildTimelineLabels([{ text: 'orphan', rule: 'z' }], events, items, {
      text: 'text',
      cover: { on: [['rule', 'rule']] },
    });
    expect(labels).toEqual([]);
  });

  test('refuses a key column the labels table lacks', () => {
    expect(() =>
      buildTimelineLabels([{ text: 'x' }], events, items, {
        text: 'text',
        cover: { on: [['rule', 'rule']] },
      }),
    ).toThrow(/labels on channel names no column "rule"/);
  });
});
