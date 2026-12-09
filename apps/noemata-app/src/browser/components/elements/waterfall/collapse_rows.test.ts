import { describe, expect, test } from 'vitest';
import type { WaterfallEvent } from '@noemata/frames/shared/blocks/nodes/blocks/waterfall/waterfall_element.ts';
import type { WaterfallRow } from './waterfall.ts';
import { collapseRows } from './collapse_rows.ts';

function ev(id: string, parentId: string | null, start: number, duration: number): WaterfallEvent {
  return { id, parentId, start, end: start + duration, duration, header: id };
}

function normalRow(event: WaterfallEvent, depth: number, hasChildren = false): WaterfallRow {
  return { kind: 'normal', event, depth, hasChildren };
}

function serializeRows(rows: WaterfallRow[]) {
  return rows.map((r) => {
    if (r.kind === 'collapsed') {
      return { kind: 'collapsed', count: r.events.length, depth: r.depth, gapCount: r.gaps.length };
    }
    return { kind: 'normal', id: r.event.id, depth: r.depth };
  });
}

describe('collapseRows', () => {
  test('returns rows unchanged when below threshold', () => {
    const rows: WaterfallRow[] = [
      normalRow(ev('a', null, 0, 10), 0),
      normalRow(ev('b', null, 10, 10), 0),
    ];
    const result = collapseRows(rows, 3);
    expect(result).toEqual(rows);
  });

  test('collapses consecutive same-label siblings at threshold', () => {
    const parent = ev('root', null, 0, 100);
    const rows: WaterfallRow[] = [
      normalRow(parent, 0, true),
      normalRow({ ...ev('c1', 'root', 10, 5), header: 'process' }, 1),
      normalRow({ ...ev('c2', 'root', 20, 5), header: 'process' }, 1),
      normalRow({ ...ev('c3', 'root', 30, 5), header: 'process' }, 1),
    ];

    const result = collapseRows(rows, 3);
    expect(serializeRows(result)).toEqual([
      { kind: 'normal', id: 'root', depth: 0 },
      { kind: 'collapsed', count: 3, depth: 1, gapCount: 2 },
    ]);
  });

  test('does not collapse when labels differ', () => {
    const rows: WaterfallRow[] = [
      normalRow({ ...ev('a', null, 0, 5), header: 'alpha' }, 0),
      normalRow({ ...ev('b', null, 10, 5), header: 'beta' }, 0),
      normalRow({ ...ev('c', null, 20, 5), header: 'alpha' }, 0),
    ];

    const result = collapseRows(rows, 2);
    expect(result).toHaveLength(3);
    expect(result.every((r) => r.kind === 'normal')).toBe(true);
  });

  test('does not collapse when parents differ', () => {
    const rows: WaterfallRow[] = [
      normalRow({ ...ev('a', 'p1', 0, 5), header: 'task' }, 1),
      normalRow({ ...ev('b', 'p2', 10, 5), header: 'task' }, 1),
    ];

    const result = collapseRows(rows, 2);
    expect(result).toHaveLength(2);
  });

  test('computes gaps correctly in collapsed group', () => {
    const rows: WaterfallRow[] = [
      normalRow({ ...ev('a', null, 0, 10), header: 'x' }, 0),
      normalRow({ ...ev('b', null, 20, 10), header: 'x' }, 0), // gap 10-20
      normalRow({ ...ev('c', null, 30, 10), header: 'x' }, 0),
    ];

    const result = collapseRows(rows, 3);
    expect(result).toHaveLength(1);
    expect(result[0].kind).toBe('collapsed');
    if (result[0].kind === 'collapsed') {
      expect(result[0].gaps).toEqual([{ start: 10, end: 20 }]);
    }
  });

  test('threshold <= 1 returns rows unchanged', () => {
    const rows: WaterfallRow[] = [normalRow(ev('a', null, 0, 10), 0)];
    expect(collapseRows(rows, 1)).toEqual(rows);
    expect(collapseRows(rows, 0)).toEqual(rows);
  });

  test('handles empty array', () => {
    expect(collapseRows([], 5)).toEqual([]);
  });
});
