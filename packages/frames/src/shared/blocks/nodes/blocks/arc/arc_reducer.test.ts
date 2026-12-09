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

describe('@block/arc', () => {
  test('aggregates rows into a one-level hierarchy; `pie` has no hole', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/arc': {
        pie: {
          from: {
            '@expr/data_table': [
              { svc: 'api', count: 30 },
              { svc: 'web', count: 90 },
              { svc: 'worker', count: 60 },
            ],
          },
          group: 'svc',
          value: 'count',
        },
      },
    });

    const root = snapshot.root!;
    expect(root.type).toBe('@element/arc');
    expect(root.props!.innerRadius).toBe(0);
    expect(root.props!.hasColorColumn).toBe(false);
    expect(normalize(root.props!.root as HierarchyNode)).toEqual({
      id: 'root',
      name: 'root',
      value: 0,
      children: [
        { id: 'root/api', name: 'api', value: 30 },
        { id: 'root/web', name: 'web', value: 90 },
        { id: 'root/worker', name: 'worker', value: 60 },
      ],
    });

    engine.dispose();
  });

  test('sums repeated keys and skips null group / non-positive values', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/arc': {
        pie: {
          from: {
            '@expr/data_table': [
              { svc: 'api', count: 10 },
              { svc: 'api', count: 5 },
              { svc: null, count: 100 },
              { svc: 'web', count: 0 },
              { svc: 'worker', count: -4 },
            ],
          },
          group: 'svc',
          value: 'count',
        },
      },
    });

    expect(normalize(snapshot.root!.props!.root as HierarchyNode)).toEqual({
      id: 'root',
      name: 'root',
      value: 0,
      children: [{ id: 'root/api', name: 'api', value: 15 }],
    });

    engine.dispose();
  });

  test('forwards the color column and both scale formats to the element', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/arc': {
        donut: {
          from: { '@expr/data_table': [{ svc: 'api', count: 1, err: 0.2 }] },
          group: 'svc',
          value: 'count',
          color: 'err',
          scales: {
            color: { scheme: 'turbo', format: 'percent' },
            value: { format: { number: { compact: true } } },
          },
          inner_radius: 0.5,
        },
      },
    });

    const props = snapshot.root!.props!;
    expect(props.innerRadius).toBe(0.5);
    expect(props.hasColorColumn).toBe(true);
    expect(props.colorScale).toEqual({ scheme: 'turbo', format: 'percent' });
    expect(props.valueFormat).toEqual({ number: { compact: true } });
    expect(props.colorFormat).toBe('percent');

    engine.dispose();
  });

  test('handles empty data', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/arc': {
        pie: { from: { '@expr/data_table': [] }, group: 'svc', value: 'count' },
      },
    });

    expect(snapshot.root!.type).toBe('@element/arc');
    expect(snapshot.root!.props!.root).toEqual({
      id: 'root',
      name: 'root',
      value: 0,
      children: [],
    });

    engine.dispose();
  });

  test('donut defaults to a centered hole, overridable per chart', async () => {
    const engine = await createTestEngine();
    const from = { '@expr/data_table': [{ svc: 'api', count: 1 }] };

    const defaulted = await renderUnwrappedAndSettle(engine, {
      '@block/arc': { donut: { from, group: 'svc', value: 'count' } },
    });
    expect(defaulted.root!.props!.innerRadius).toBe(0.6);

    const overridden = await renderUnwrappedAndSettle(engine, {
      '@block/arc': { donut: { from, group: 'svc', value: 'count', inner_radius: 0.3 } },
    });
    expect(overridden.root!.props!.innerRadius).toBe(0.3);

    engine.dispose();
  });

  test('sunburst builds a multi-level hierarchy for the shared renderer', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/arc': {
        sunburst: {
          from: {
            '@expr/data_table': [
              { team: 'platform', svc: 'api', cost: 100 },
              { team: 'platform', svc: 'web', cost: 50 },
              { team: 'data', svc: 'etl', cost: 30 },
            ],
          },
          group: ['team', 'svc'],
          value: 'cost',
        },
      },
    });

    const root = snapshot.root!;
    expect(root.type).toBe('@element/arc');
    expect(root.props!.innerRadius).toBe(0);
    expect(normalize(root.props!.root as HierarchyNode)).toEqual({
      id: 'root',
      name: 'root',
      value: 0,
      children: [
        {
          id: 'root/data',
          name: 'data',
          value: 0,
          children: [{ id: 'root/data/etl', name: 'etl', value: 30 }],
        },
        {
          id: 'root/platform',
          name: 'platform',
          value: 0,
          children: [
            { id: 'root/platform/api', name: 'api', value: 100 },
            { id: 'root/platform/web', name: 'web', value: 50 },
          ],
        },
      ],
    });

    engine.dispose();
  });
});
