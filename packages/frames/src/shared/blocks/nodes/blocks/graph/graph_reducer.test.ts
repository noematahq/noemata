import { describe, expect, test } from 'vitest';
import type {
  GraphNode,
  GraphEdge,
} from '@noemata/frames/shared/blocks/nodes/blocks/graph/graph_element.ts';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';
import {
  createTestEngine,
  renderUnwrappedAndSettle,
  unwrapBoundary,
} from '../../testing/create_test_engine.ts';

describe('@block/graph', () => {
  test('derives nodes from edge endpoints', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/graph': {
        from: {
          '@expr/data_table': [
            { src: 'a', dst: 'b', col: 'warning' },
            { src: 'b', dst: 'c', col: null },
          ],
        },
        source: 'src',
        target: 'dst',
        color: 'col',
      },
    });

    const root = snapshot.root!;
    expect(root.type).toBe('@element/graph');

    const nodes = root.props!.nodes as Map<string, GraphNode>;
    expect(nodes.size).toBe(3);
    expect(nodes.get('a')).toEqual({ title: 'a' });
    expect(nodes.get('b')).toEqual({ title: 'b' });
    expect(nodes.get('c')).toEqual({ title: 'c' });

    const edges = root.props!.edges as GraphEdge[];
    expect(edges).toHaveLength(2);
    expect(edges[0]).toEqual({ from: 'a', to: 'b', color: 'warning', icon: undefined });
    expect(edges[1]).toEqual({ from: 'b', to: 'c', color: null, icon: undefined });

    engine.dispose();
  });

  test('forwards layout config', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/graph': {
        from: { '@expr/data_table': [{ src: 'a', dst: 'b' }] },
        source: 'src',
        target: 'dst',
        layout: { algorithm: 'force', direction: 'RIGHT' },
      },
    });

    expect(snapshot.root!.props!.layout).toEqual({
      algorithm: 'force',
      direction: 'RIGHT',
    });

    engine.dispose();
  });

  test('maps the authored node_style and chip_size to the element props', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/graph': {
        from: { '@expr/data_table': [{ src: 'a', dst: 'b' }] },
        source: 'src',
        target: 'dst',
        layout: { node_style: 'chip', chip_size: 'xs' },
      },
    });

    expect(snapshot.root!.props!.layout).toEqual({ nodeStyle: 'chip', chipSize: 'xs' });

    engine.dispose();
  });

  test('handles empty graph', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/graph': {
        from: { '@expr/data_table': [] },
        source: 'src',
        target: 'dst',
      },
    });

    const root = snapshot.root!;
    expect(root.type).toBe('@element/graph');
    expect((root.props!.nodes as Map<string, GraphNode>).size).toBe(0);
    expect(root.props!.edges).toEqual([]);

    engine.dispose();
  });

  test('carries edge weights and enriches vertices from the nodes table', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/graph': {
        from: {
          '@expr/data_table': [
            { src: 'a', dst: 'b', calls: 120 },
            { src: 'b', dst: 'c', calls: 12 },
          ],
        },
        source: 'src',
        target: 'dst',
        weight: 'calls',
        nodes: {
          from: {
            '@expr/data_table': [
              { ServiceName: 'a', Rps: 4.2 },
              { ServiceName: 'b', Rps: 1.1 },
              { ServiceName: 'isolated', Rps: 0.2 },
            ],
          },
          id: 'ServiceName',
          click: {
            '@block/drawer': {
              title: 'Service',
              '@block/text': 'detail',
            },
          },
        },
      },
    });

    const root = snapshot.root!;
    const edges = root.props!.edges as GraphEdge[];
    expect(edges.map((e) => e.weight)).toEqual([120, 12]);

    const nodes = root.props!.nodes as Map<string, GraphNode>;
    // Vertices with a metadata row are clickable; bare endpoints are not,
    // and metadata rows without an edge still render as vertices.
    expect([...nodes.keys()].sort()).toEqual(['a', 'b', 'c', 'isolated']);
    expect(nodes.get('a')).toEqual({ title: 'a', clickable: true });
    expect(nodes.get('c')).toEqual({ title: 'c' });
    expect(nodes.get('isolated')).toEqual({ title: 'isolated', clickable: true });

    expect(root.props!.nodeAriaHasPopup).toBe('dialog');
    expect(typeof root.props!.onNodeClick).toBe('function');
    const children = (root.props!.children ?? {}) as { detail?: unknown };
    expect(children.detail ?? null).toBeNull();

    engine.dispose();
  });

  test('node click renders the row-scoped detail surface', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/graph': {
        from: {
          '@expr/data_table': [{ src: 'a', dst: 'b' }],
        },
        source: 'src',
        target: 'dst',
        nodes: {
          from: { '@expr/data_table': [{ ServiceName: 'a', Rps: 4.2 }] },
          id: 'ServiceName',
          click: {
            '@block/drawer': {
              title: 'Service',
              '@block/text': { text: { '@expr/get_context': 'ServiceName' } },
            },
          },
        },
      },
    });

    const onNodeClick = snapshot.root!.props!.onNodeClick as (id: string) => void;

    // A vertex without a metadata row is inert.
    onNodeClick('b');
    await engine.waitUntilSettled();
    let root = unwrapBoundary(engine.buildSnapshot().root!);
    let children = (root.props!.children ?? {}) as { detail?: SnapshotNode | null };
    expect(children.detail ?? null).toBeNull();

    onNodeClick('a');
    await engine.waitUntilSettled();
    root = unwrapBoundary(engine.buildSnapshot().root!);
    children = (root.props!.children ?? {}) as { detail?: SnapshotNode | null };
    const detail = children.detail ?? null;
    expect(detail).not.toBeNull();
    expect(detail!.type).toBe('@element/drawer');
    const detailProps = detail!.props as {
      open: boolean;
      children: { body: { type: string; props: { text: string } } };
    };
    expect(detailProps.open).toBe(true);
    expect(detailProps.children.body.props.text).toBe('a');

    engine.dispose();
  });

  test('group click opens with the first vertex row in context', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/graph': {
        from: { '@expr/data_table': [{ src: 'shop/cart', dst: 'shop/redis' }] },
        source: 'src',
        target: 'dst',
        nodes: {
          from: {
            '@expr/data_table': [
              { Id: 'shop/cart', Namespace: 'shop' },
              { Id: 'shop/redis', Namespace: 'shop' },
            ],
          },
          id: 'Id',
          group: {
            by: 'Namespace',
            click: {
              '@block/drawer': {
                title: 'Namespace',
                '@block/text': { text: { '@expr/get_context': 'Namespace' } },
              },
            },
          },
        },
      },
    });

    expect(snapshot.errorCount).toBe(0);
    const root = unwrapBoundary(snapshot.root!);
    expect(root.props!.groupAriaHasPopup).toBe('dialog');
    const onGroupClick = root.props!.onGroupClick as (group: string) => void;

    onGroupClick('shop');
    await engine.waitUntilSettled();
    const after = unwrapBoundary(engine.buildSnapshot().root!);
    const children = (after.props!.children ?? {}) as { groupDetail?: SnapshotNode | null };
    const detail = children.groupDetail ?? null;
    expect(detail?.type).toBe('@element/drawer');
    const detailProps = detail!.props as { children: { body: { props: { text: string } } } };
    expect(detailProps.children.body.props.text).toBe('shop');

    engine.dispose();
  });

  test('takes vertex icons from the nodes table, per vertex', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/graph': {
        from: {
          '@expr/data_table': [
            { src: 'a', dst: 'b' },
            { src: 'b', dst: 'c' },
          ],
        },
        source: 'src',
        target: 'dst',
        nodes: {
          from: {
            '@expr/data_table': [
              { ServiceName: 'a', Icon: 'go' },
              // Empty name: the row exists but has nothing to mark.
              { ServiceName: 'b', Icon: '' },
            ],
          },
          id: 'ServiceName',
          icon: 'Icon',
        },
      },
    });

    const nodes = snapshot.root!.props!.nodes as Map<string, GraphNode>;
    // An empty name, and a vertex with no row at all, both fall back to the
    // default glyph rather than dropping the vertex.
    expect(nodes.get('a')).toEqual({ title: 'a', iconType: 'go' });
    expect(nodes.get('b')).toEqual({ title: 'b' });
    expect(nodes.get('c')).toEqual({ title: 'c' });
  });

  test('takes vertex tones from the nodes table, per vertex', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/graph': {
        from: {
          '@expr/data_table': [
            { src: 'a', dst: 'b' },
            { src: 'b', dst: 'c' },
          ],
        },
        source: 'src',
        target: 'dst',
        nodes: {
          from: {
            '@expr/data_table': [
              { ServiceName: 'a', Tone: 'error' },
              { ServiceName: 'b', Tone: '' },
              { ServiceName: 'c', Tone: 'red' },
            ],
          },
          id: 'ServiceName',
          color: 'Tone',
        },
      },
    });

    const nodes = snapshot.root!.props!.nodes as Map<string, GraphNode>;
    // Empty and unknown tone names keep the neutral style.
    expect(Object.fromEntries(nodes)).toEqual({
      a: { title: 'a', color: 'error' },
      b: { title: 'b' },
      c: { title: 'c' },
    });

    engine.dispose();
  });

  test('takes vertex groups from the nodes table, per vertex', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/graph': {
        from: {
          '@expr/data_table': [
            { src: 'shop/cart', dst: 'shop/redis' },
            { src: 'shop/cart', dst: 'ext' },
          ],
        },
        source: 'src',
        target: 'dst',
        nodes: {
          from: {
            '@expr/data_table': [
              { Id: 'shop/cart', Namespace: 'shop' },
              { Id: 'shop/redis', Namespace: 'shop' },
              { Id: 'kube-system/dns', Namespace: 'kube-system' },
              { Id: 'ext', Namespace: '' },
            ],
          },
          id: 'Id',
          group: 'Namespace',
        },
      },
    });

    const nodes = snapshot.root!.props!.nodes as Map<string, GraphNode>;
    // A vertex with an empty label stays outside the group boxes.
    expect(Object.fromEntries(nodes)).toEqual({
      'shop/cart': { title: 'shop/cart', group: 'shop' },
      'shop/redis': { title: 'shop/redis', group: 'shop' },
      'kube-system/dns': { title: 'kube-system/dns', group: 'kube-system' },
      ext: { title: 'ext' },
    });

    engine.dispose();
  });

  test('deduplicates nodes appearing in multiple edges', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/graph': {
        from: {
          '@expr/data_table': [
            { src: 'x', dst: 'y' },
            { src: 'y', dst: 'z' },
            { src: 'z', dst: 'x' },
          ],
        },
        source: 'src',
        target: 'dst',
      },
    });

    const nodes = snapshot.root!.props!.nodes as Map<string, GraphNode>;
    expect(nodes.size).toBe(3);
    expect([...nodes.keys()].sort()).toEqual(['x', 'y', 'z']);

    engine.dispose();
  });

  // Graph is the one block whose channels straddle two levels — edge channels at
  // the top, vertex channels under `nodes` — so it spells its resolution walk out
  // instead of taking a flat key list, and `nodes.click` must stay unresolved.
  test('resolves edge and vertex channel expressions', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        extend: {
          srcCol: { '@expr/state': 'a' },
          idCol: { '@expr/state': 'n' },
          groupCol: { '@expr/state': 'ns' },
        },
        block: {
          '@block/graph': {
            from: { '@expr/data_table': [{ a: 'x', b: 'y' }] },
            source: { '@expr/get_context': 'srcCol' },
            target: 'b',
            nodes: {
              from: { '@expr/data_table': [{ n: 'x', ic: 'box', ns: 'shop' }] },
              id: { '@expr/get_context': 'idCol' },
              icon: 'ic',
              group: { '@expr/get_context': 'groupCol' },
            },
          },
        },
      },
    });

    const root = unwrapBoundary(snapshot.root!);
    expect(snapshot.errorCount).toBe(0);
    const nodes = root.props!.nodes as Map<string, GraphNode>;
    // The edge uses `srcCol`; the vertex row uses `idCol` and `groupCol`.
    expect(root.props!.edges).toEqual([{ from: 'x', to: 'y', color: undefined }]);
    expect(nodes.get('x')).toEqual({ title: 'x', iconType: 'box', group: 'shop' });
    engine.dispose();
  });
});
