import { describe, expect, test } from 'vitest';
import { createTestEngine, renderUnwrappedAndSettle } from '../../testing/create_test_engine.ts';
import type { HierarchyNode } from '../hierarchy/hierarchy_node.ts';

/** Recursively sort children for stable, readable assertions. */
function normalize(node: HierarchyNode): HierarchyNode {
  return {
    id: node.id,
    name: node.name,
    value: node.value,
    ...(node.colorValue !== undefined ? { colorValue: node.colorValue } : {}),
    ...(node.children && node.children.length > 0
      ? { children: [...node.children].sort((a, b) => a.id.localeCompare(b.id)).map(normalize) }
      : {}),
  };
}

describe('@block/treemap', () => {
  test('aggregates rows into a two-level hierarchy', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/treemap': {
        from: {
          '@expr/data_table': [
            { ns: 'platform', pod: 'a', cpu: 100 },
            { ns: 'platform', pod: 'b', cpu: 50 },
            { ns: 'data', pod: 'c', cpu: 30 },
          ],
        },
        group: ['ns', 'pod'],
        value: 'cpu',
      },
    });

    const root = snapshot.root!;
    expect(root.type).toBe('@element/treemap');
    expect(root.props!.hasColorColumn).toBe(false);
    expect(normalize(root.props!.root as HierarchyNode)).toEqual({
      id: 'root',
      name: 'root',
      value: 0,
      children: [
        {
          id: 'root/data',
          name: 'data',
          value: 0,
          children: [{ id: 'root/data/c', name: 'c', value: 30 }],
        },
        {
          id: 'root/platform',
          name: 'platform',
          value: 0,
          children: [
            { id: 'root/platform/a', name: 'a', value: 100 },
            { id: 'root/platform/b', name: 'b', value: 50 },
          ],
        },
      ],
    });

    engine.dispose();
  });

  test('sums repeated leaf paths and skips non-positive values', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/treemap': {
        from: {
          '@expr/data_table': [
            { team: 'a', svc: 'ec2', cost: 100 },
            { team: 'a', svc: 'ec2', cost: 50 },
            { team: 'a', svc: 's3', cost: 0 },
            { team: 'a', svc: 'rds', cost: -10 },
          ],
        },
        group: ['team', 'svc'],
        value: 'cost',
      },
    });

    expect(normalize(snapshot.root!.props!.root as HierarchyNode)).toEqual({
      id: 'root',
      name: 'root',
      value: 0,
      children: [
        {
          id: 'root/a',
          name: 'a',
          value: 0,
          children: [{ id: 'root/a/ec2', name: 'ec2', value: 150 }],
        },
      ],
    });

    engine.dispose();
  });

  test('skips rows with null group columns', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/treemap': {
        from: {
          '@expr/data_table': [
            { ns: 'x', pod: 'p1', cpu: 10 },
            { ns: null, pod: 'p2', cpu: 20 },
            { ns: 'x', pod: null, cpu: 30 },
          ],
        },
        group: ['ns', 'pod'],
        value: 'cpu',
      },
    });

    expect(normalize(snapshot.root!.props!.root as HierarchyNode)).toEqual({
      id: 'root',
      name: 'root',
      value: 0,
      children: [
        {
          id: 'root/x',
          name: 'x',
          value: 0,
          children: [{ id: 'root/x/p1', name: 'p1', value: 10 }],
        },
      ],
    });

    engine.dispose();
  });

  test('captures color column at leaves', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/treemap': {
        from: {
          '@expr/data_table': [
            { svc: 'api', host: 'a', requests: 100, err: 0.01 },
            { svc: 'api', host: 'b', requests: 200, err: 0.07 },
          ],
        },
        group: ['svc', 'host'],
        value: 'requests',
        color: 'err',
        scales: { color: { type: 'linear', scheme: 'turbo' } },
      },
    });

    const root = snapshot.root!;
    expect(root.props!.hasColorColumn).toBe(true);
    expect(root.props!.colorScale).toEqual({ type: 'linear', scheme: 'turbo' });
    expect(normalize(root.props!.root as HierarchyNode)).toEqual({
      id: 'root',
      name: 'root',
      value: 0,
      children: [
        {
          id: 'root/api',
          name: 'api',
          value: 0,
          children: [
            { id: 'root/api/a', name: 'a', value: 100, colorValue: 0.01 },
            { id: 'root/api/b', name: 'b', value: 200, colorValue: 0.07 },
          ],
        },
      ],
    });

    engine.dispose();
  });

  test('accepts a single group column as shorthand', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/treemap': {
        from: {
          '@expr/data_table': [
            { svc: 'api', cost: 100 },
            { svc: 'web', cost: 50 },
          ],
        },
        group: 'svc',
        value: 'cost',
      },
    });

    expect(normalize(snapshot.root!.props!.root as HierarchyNode)).toEqual({
      id: 'root',
      name: 'root',
      value: 0,
      children: [
        { id: 'root/api', name: 'api', value: 100 },
        { id: 'root/web', name: 'web', value: 50 },
      ],
    });

    engine.dispose();
  });

  test('forwards value and color scale formats', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/treemap': {
        from: { '@expr/data_table': [{ a: 'x', v: 1, c: 0.5 }] },
        group: ['a'],
        value: 'v',
        color: 'c',
        scales: { value: { format: { currency: 'USD' } }, color: { format: 'percent' } },
      },
    });

    const props = snapshot.root!.props!;
    expect(props.valueFormat).toEqual({ currency: 'USD' });
    expect(props.colorFormat).toBe('percent');
    engine.dispose();
  });

  test('resolves expression-valued scale formats before the element sees them', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/treemap': {
        from: { '@expr/data_table': [{ a: 'x', v: 1, c: 0.5 }] },
        group: ['a'],
        value: 'v',
        color: 'c',
        scales: {
          value: { format: { '@expr/literal': { currency: 'USD' } } },
          color: { format: { '@expr/literal': 'percent' } },
        },
      },
    } as never);

    // A hierarchy element has no compiler, so both must arrive as literals.
    const props = snapshot.root!.props!;
    expect(props.valueFormat).toEqual({ currency: 'USD' });
    expect(props.colorFormat).toBe('percent');
    engine.dispose();
  });

  test('handles empty data', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/treemap': {
        from: { '@expr/data_table': [] },
        group: ['a'],
        value: 'v',
      },
    });

    expect(snapshot.root!.props!.root).toEqual({
      id: 'root',
      name: 'root',
      value: 0,
      children: [],
    });
    engine.dispose();
  });

  // The channels name columns of the resolved table, so an expression in one has
  // to become that name before `buildHierarchy` reads the rows. `@block/arc`,
  // `@block/waffle`, `@block/waterfall` and `@block/graph` resolve theirs
  // through the same `useResolvedFields`.
  test('resolves an expression channel to the column it names', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        extend: { breakdown: { '@expr/state': 'ns' } },
        block: {
          '@block/treemap': {
            from: {
              '@expr/data_table': [
                { ns: 'platform', team: 'core', cpu: 100 },
                { ns: 'data', team: 'core', cpu: 30 },
              ],
            },
            group: { '@expr/get_context': 'breakdown' },
            value: 'cpu',
          },
        },
      },
    });

    const root = snapshot.root!;
    expect(root.type).toBe('@element/treemap');
    expect(normalize(root.props!.root as HierarchyNode).children?.map((c) => c.id)).toEqual([
      'root/data',
      'root/platform',
    ]);
    engine.dispose();
  });
});
