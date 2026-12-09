import { describe, expect, it } from 'vitest';
import { computeLayout, type LayoutResult } from './graph_layout.ts';
import { GROUP_PADDING } from './graph_constants.ts';

const NODE = { width: 144, height: 24 };
const SPACING = { layerGap: 40, nodeGap: 12 };

/** Whether a vertex at `position` fits inside `group`, below the label band. */
function inside(position: { x: number; y: number }, group: LayoutResult['groups'][number]) {
  return (
    position.x >= group.x + GROUP_PADDING.side &&
    position.y >= group.y + GROUP_PADDING.top &&
    position.x + NODE.width <= group.x + group.width - GROUP_PADDING.side &&
    position.y + NODE.height <= group.y + group.height - GROUP_PADDING.side
  );
}

function overlaps(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

const VERTICES = [
  { id: 'shop/cart', group: 'shop' },
  { id: 'shop/checkout', group: 'shop' },
  { id: 'shop/redis', group: 'shop' },
  { id: 'kube-system/dns', group: 'kube-system' },
  { id: 'external' },
];
const EDGES = [
  { from: 'external', to: 'shop/checkout' },
  { from: 'shop/checkout', to: 'shop/cart' },
  { from: 'shop/cart', to: 'shop/redis' },
  { from: 'shop/cart', to: 'kube-system/dns' },
];

describe('computeLayout', () => {
  it('positions grouped vertices inside one box per group', async () => {
    const result = await computeLayout(
      VERTICES,
      EDGES,
      { algorithm: 'layered', direction: 'RIGHT' },
      NODE,
      SPACING,
    );

    expect(result.groups.map(({ id, label }) => ({ id, label }))).toEqual([
      { id: 'group:shop', label: 'shop' },
      { id: 'group:kube-system', label: 'kube-system' },
    ]);
    const [shop, kubeSystem] = result.groups;
    const membership = Object.fromEntries(
      VERTICES.map(({ id }) => {
        const position = result.positions.get(id)!;
        return [id, { shop: inside(position, shop), kubeSystem: inside(position, kubeSystem) }];
      }),
    );
    expect(membership).toEqual({
      'shop/cart': { shop: true, kubeSystem: false },
      'shop/checkout': { shop: true, kubeSystem: false },
      'shop/redis': { shop: true, kubeSystem: false },
      'kube-system/dns': { shop: false, kubeSystem: true },
      external: { shop: false, kubeSystem: false },
    });
    expect(overlaps(shop, kubeSystem)).toBe(false);
    expect(overlaps({ ...result.positions.get('external')!, ...NODE }, shop)).toBe(false);
  });

  it('measures the extent over the group boxes', async () => {
    const result = await computeLayout(
      [{ id: 'a', group: 'g' }],
      [],
      { algorithm: 'layered' },
      NODE,
      SPACING,
    );

    expect(result.size).toEqual({
      width: NODE.width + 2 * GROUP_PADDING.side,
      height: NODE.height + GROUP_PADDING.top + GROUP_PADDING.side,
    });
  });

  it('gives a group an id distinct from every vertex id', async () => {
    const result = await computeLayout(
      [{ id: 'group:g' }, { id: 'a', group: 'g' }],
      [],
      { algorithm: 'layered' },
      NODE,
      SPACING,
    );

    expect(result.groups.map(({ id }) => id)).toEqual(['group:g#1']);
    expect([...result.positions.keys()].sort()).toEqual(['a', 'group:g']);
  });

  it.each(['tree', 'force'] as const)('ignores groups with the %s algorithm', async (algorithm) => {
    const result = await computeLayout(VERTICES, EDGES, { algorithm }, NODE, SPACING);

    expect(result.groups).toEqual([]);
    expect([...result.positions.keys()].sort()).toEqual(VERTICES.map(({ id }) => id).sort());
  });
});
