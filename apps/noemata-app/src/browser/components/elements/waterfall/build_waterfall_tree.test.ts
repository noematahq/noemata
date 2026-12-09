import { describe, expect, test } from 'vitest';
import type { WaterfallEvent } from '@noemata/frames/shared/blocks/nodes/blocks/waterfall/waterfall_element.ts';
import { buildWaterfallTree, ORPHAN_PARENT_ID } from './build_waterfall_tree.ts';

function ev(id: string, parentId: string | null, start: number, duration: number): WaterfallEvent {
  return {
    id,
    parentId,
    start,
    end: start + duration,
    duration,
    header: id,
  };
}

function serializeRows(rows: ReturnType<typeof buildWaterfallTree>['rows']) {
  return rows.map((r) => ({
    id: r.event.id,
    depth: r.depth,
    kind: r.kind,
    hasChildren: r.hasChildren,
  }));
}

describe('buildWaterfallTree', () => {
  test('returns empty for no events', () => {
    const result = buildWaterfallTree([]);
    expect(result.rows).toEqual([]);
    expect(result.minStart).toBe(0);
    expect(result.maxEnd).toBe(0);
  });

  test('nested: simple parent/child hierarchy', () => {
    const events = [
      ev('root', null, 0, 100),
      ev('child-a', 'root', 10, 30),
      ev('child-b', 'root', 50, 40),
      ev('grandchild', 'child-a', 15, 10),
    ];

    const result = buildWaterfallTree(events);
    expect(serializeRows(result.rows)).toEqual([
      { id: 'root', depth: 0, kind: 'normal', hasChildren: true },
      { id: 'child-a', depth: 1, kind: 'normal', hasChildren: true },
      { id: 'grandchild', depth: 2, kind: 'normal', hasChildren: false },
      { id: 'child-b', depth: 1, kind: 'normal', hasChildren: false },
    ]);
  });

  test('nested: children sorted by start time', () => {
    const events = [
      ev('root', null, 0, 100),
      ev('late', 'root', 80, 10),
      ev('early', 'root', 5, 10),
    ];

    const result = buildWaterfallTree(events);
    const ids = result.rows.map((r) => r.event.id);
    expect(ids).toEqual(['root', 'early', 'late']);
  });

  test('nested: handles orphans', () => {
    const events = [
      ev('root', null, 0, 100),
      ev('child', 'root', 10, 20),
      ev('orphan', 'missing-parent', 50, 30),
    ];

    const result = buildWaterfallTree(events);
    const ids = result.rows.map((r) => r.event.id);
    expect(ids).toContain(ORPHAN_PARENT_ID);
    expect(ids).toContain('orphan');

    const orphanRow = result.rows.find((r) => r.event.id === 'orphan')!;
    expect(orphanRow.depth).toBe(1); // child of synthetic parent
  });

  test('nested: handles self-referencing cycle', () => {
    const events = [
      ev('root', null, 0, 50),
      ev('cycle', 'cycle', 10, 20), // self-reference → treated as root
    ];

    const result = buildWaterfallTree(events);
    const ids = result.rows.map((r) => r.event.id);
    expect(ids).toContain('cycle');
    // Should not hang or loop infinitely
  });

  test('nested: handles mutual cycle', () => {
    const events = [ev('a', 'b', 0, 50), ev('b', 'a', 10, 30)];

    const result = buildWaterfallTree(events);
    // Both should appear exactly once (cycle detection)
    const ids = result.rows.map((r) => r.event.id);
    expect(ids.filter((id) => id === 'a')).toHaveLength(1);
    expect(ids.filter((id) => id === 'b')).toHaveLength(1);
  });

  test('flat: all events at depth 0, sorted by start', () => {
    const events = [ev('c', 'root', 30, 10), ev('a', null, 0, 50), ev('b', 'a', 10, 20)];

    const result = buildWaterfallTree(events, { flat: {} });
    expect(serializeRows(result.rows)).toEqual([
      { id: 'a', depth: 0, kind: 'normal', hasChildren: true },
      { id: 'b', depth: 0, kind: 'normal', hasChildren: false },
      { id: 'c', depth: 0, kind: 'normal', hasChildren: false },
    ]);
  });

  test('computes minStart and maxEnd correctly', () => {
    const events = [ev('a', null, 100, 50), ev('b', null, 80, 200)];

    const result = buildWaterfallTree(events);
    expect(result.minStart).toBe(80);
    expect(result.maxEnd).toBe(280);
  });
});
