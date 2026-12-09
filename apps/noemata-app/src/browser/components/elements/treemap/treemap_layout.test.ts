import { describe, expect, test } from 'vitest';
import type { HierarchyNode } from '@noemata/frames/shared/blocks/nodes/blocks/hierarchy/hierarchy_node.ts';
import {
  collectCells,
  findNodeById,
  headerHeight,
  isVisibleAt,
  layoutTreemap,
} from './treemap_layout.ts';

const SAMPLE: HierarchyNode = {
  id: 'root',
  name: 'root',
  value: 0,
  children: [
    {
      id: 'root/a',
      name: 'a',
      value: 0,
      children: [
        { id: 'root/a/x', name: 'x', value: 10 },
        { id: 'root/a/y', name: 'y', value: 20 },
      ],
    },
    {
      id: 'root/b',
      name: 'b',
      value: 0,
      children: [{ id: 'root/b/z', name: 'z', value: 5 }],
    },
  ],
};

function layout(width = 200, height = 100) {
  return layoutTreemap(SAMPLE, { width, height });
}

describe('findNodeById', () => {
  test('returns the matching descendant', () => {
    const root = layout();
    expect(findNodeById(root, 'root/a/x')?.data.name).toBe('x');
    expect(findNodeById(root, 'root/b')?.data.name).toBe('b');
  });

  test('returns the root when given the root id', () => {
    const root = layout();
    expect(findNodeById(root, 'root')).toBe(root);
  });

  test('returns null when the id is unknown', () => {
    const root = layout();
    expect(findNodeById(root, 'nope')).toBe(null);
  });
});

describe('headerHeight', () => {
  test('the root has no band — its name lives in the breadcrumb', () => {
    const root = layout();
    expect(headerHeight(root)).toBe(0);
    expect(root.children?.every((child) => child.y0 === root.y0)).toBe(true);
  });

  test('a group large enough to letter reserves a band its children sit below', () => {
    const root = layout();
    const a = findNodeById(root, 'root/a')!;
    expect(headerHeight(a)).toBe(22);
    expect(Math.min(...a.children!.map((child) => child.y0))).toBe(a.y0 + 22);
  });

  test('a group too small to letter reserves nothing, so no blank strip is left', () => {
    // 40px wide is under the band's minimum width at every level.
    const root = layout(40, 400);
    const a = findNodeById(root, 'root/a')!;
    expect(headerHeight(a)).toBe(0);
    expect(a.children!.some((child) => child.y0 === a.y0)).toBe(true);
  });

  test('a leaf has no band', () => {
    const root = layout();
    expect(headerHeight(findNodeById(root, 'root/a/x')!)).toBe(0);
  });
});

describe('isVisibleAt', () => {
  test('includes any descendant of focus', () => {
    const root = layout();
    const a = findNodeById(root, 'root/a')!;
    expect(isVisibleAt(findNodeById(root, 'root/a/x')!, root)).toBe(true);
    expect(isVisibleAt(findNodeById(root, 'root/a/x')!, a)).toBe(true);
    expect(isVisibleAt(findNodeById(root, 'root/b')!, a)).toBe(false);
  });

  test('the focus itself is never visible', () => {
    const root = layout();
    expect(isVisibleAt(root, root)).toBe(false);
  });
});

describe('collectCells', () => {
  test('at root includes the full tree', () => {
    const root = layout();
    const cells = collectCells(root).map((n) => n.data.id);
    expect(cells.sort()).toEqual(['root/a', 'root/a/x', 'root/a/y', 'root/b', 'root/b/z']);
  });

  test('at A includes the focus subtree plus the focus siblings (so they re-appear on zoom-out)', () => {
    const root = layout();
    const a = findNodeById(root, 'root/a')!;
    const cells = collectCells(a).map((n) => n.data.id);
    expect(cells.sort()).toEqual(['root/a', 'root/a/x', 'root/a/y', 'root/b', 'root/b/z']);
  });
});
