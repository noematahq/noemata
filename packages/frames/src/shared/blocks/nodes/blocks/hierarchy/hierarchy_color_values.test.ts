import { describe, expect, test } from 'vitest';
import type { HierarchyNode } from './hierarchy_node.ts';
import { hierarchyColorValues } from './hierarchy_color_values.ts';

function leaf(name: string, value: number, colorValue?: string): HierarchyNode {
  return { id: `root/${name}`, name, value, ...(colorValue !== undefined && { colorValue }) };
}

function tree(children: HierarchyNode[]): HierarchyNode {
  return { id: 'root', name: 'root', value: 0, children };
}

describe('hierarchyColorValues', () => {
  test('without a colour column, returns the top-level group names', () => {
    const root = tree([leaf('opus', 5), leaf('fable', 3)]);
    expect(hierarchyColorValues(root, false)).toEqual(['opus', 'fable']);
  });

  test('with a colour column, returns the leaves’ distinct colour values', () => {
    const root: HierarchyNode = tree([
      {
        id: 'root/a',
        name: 'a',
        value: 0,
        children: [leaf('a1', 1, 'ok'), leaf('a2', 2, 'error')],
      },
      { id: 'root/b', name: 'b', value: 0, children: [leaf('b1', 3, 'ok')] },
    ]);
    expect([...hierarchyColorValues(root, true)].sort()).toEqual(['error', 'ok']);
  });

  test('skips null/undefined leaf colour values', () => {
    const root = tree([
      leaf('a', 1, 'ok'),
      { id: 'root/b', name: 'b', value: 2, colorValue: null },
    ]);
    expect(hierarchyColorValues(root, true)).toEqual(['ok']);
  });

  test('returns [] for an empty tree', () => {
    expect(hierarchyColorValues(null, false)).toEqual([]);
    expect(hierarchyColorValues(tree([]), true)).toEqual([]);
  });
});
