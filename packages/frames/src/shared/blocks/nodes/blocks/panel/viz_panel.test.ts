import { describe, expect, test } from 'vitest';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

/** The `@element/panel` a viz block wraps itself in. */
function panelOf(root: SnapshotNode | null): SnapshotNode | null {
  if (root?.type !== '@element/inspectable') {
    return null;
  }
  const panel = root.props!.children as SnapshotNode;
  return panel.type === '@element/panel' ? panel : null;
}

const TREEMAP_DATA = {
  '@expr/data_table': [{ a: 'x', v: 1 }],
};

describe('viz block panel props', () => {
  test('a viz block renders inside a panel card by default', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/treemap': { from: TREEMAP_DATA, group: 'a', value: 'v' },
    });
    const panel = panelOf(snapshot.root);
    expect(panel?.props).toMatchObject({ chrome: true, padding: 'lg' });
    const body = (panel!.props!.children as { body: SnapshotNode }).body;
    expect(body.type).toBe('@element/treemap');
    engine.dispose();
  });

  test('chrome: false drops the surface and its inset, keeping the panel', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/treemap': { from: TREEMAP_DATA, group: 'a', value: 'v', chrome: false },
    });
    const panel = panelOf(snapshot.root)!;
    expect(panel.props).toMatchObject({ chrome: false, padding: 'none' });
    // No header props authored, so the card renders as the bare body.
    expect(panel.props!.children).not.toHaveProperty('title');
    engine.dispose();
  });

  test('an explicit padding survives chrome: false', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/treemap': {
        from: TREEMAP_DATA,
        group: 'a',
        value: 'v',
        chrome: false,
        padding: 'sm',
      },
    });
    expect(panelOf(snapshot.root)!.props).toMatchObject({ chrome: false, padding: 'sm' });
    engine.dispose();
  });

  test('justify_content reaches the panel element only when authored', async () => {
    const engine = await createTestEngine();
    const authored = await renderAndSettle(engine, {
      '@block/treemap': { from: TREEMAP_DATA, group: 'a', value: 'v', justify_content: 'center' },
    });
    expect(panelOf(authored.root)!.props).toMatchObject({ justifyContent: 'center' });
    const unauthored = await renderAndSettle(engine, {
      '@block/treemap': { from: TREEMAP_DATA, group: 'a', value: 'v' },
    });
    expect(panelOf(unauthored.root)!.props).not.toHaveProperty('justifyContent');
    engine.dispose();
  });

  test('title and description render into the header', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/treemap': {
        from: TREEMAP_DATA,
        group: 'a',
        value: 'v',
        title: 'Usage',
        description: 'by namespace',
      },
    });
    const panel = panelOf(snapshot.root)!;
    expect(panel.props).toMatchObject({ padding: 'lg', height: 'fill' });
    const children = panel.props!.children as { title: SnapshotNode; description: SnapshotNode };
    expect(children.description).toMatchObject({
      type: '@element/tooltip',
      props: { content: 'by namespace' },
    });
    expect(children.title.type).toBe('@element/text');
    expect(children.title.props).toMatchObject({ text: 'Usage' });
    engine.dispose();
  });

  test('aside threads into the aside child slot', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/treemap': {
        from: TREEMAP_DATA,
        group: 'a',
        value: 'v',
        title: 'Usage',
        aside: { '@block/badge': { title: 'Switcher' } },
      },
    });
    const panel = panelOf(snapshot.root)!;
    const children = panel.props!.children as {
      title: SnapshotNode;
      aside: SnapshotNode;
      body: SnapshotNode;
    };
    expect(children.title.type).toBe('@element/text');
    expect(children.aside.type).toBe('@element/badge');
    expect(children.body.type).toBe('@element/treemap');
    engine.dispose();
  });

  test('a malformed variant input keeps its boundary, error and all', async () => {
    const engine = await createTestEngine();

    // Two mark keys: `fromExternalVariant` rejects it. The extractors that read
    // the panel props and the declared id run where nothing may throw, so this
    // has to surface from the reduction INSIDE the boundary.
    const snapshot = await renderAndSettle(engine, {
      '@block/plot': {
        line_y: { from: { '@expr/data_table': [{ _ts: 1, y: 2 }] }, x: '_ts', y: 'y' },
        bar_y: { from: { '@expr/data_table': [{ _ts: 1, y: 2 }] }, x: '_ts', y: 'y' },
      },
    } as unknown as AbstractBlock);

    expect(snapshot.root!.type).toBe('@element/inspectable');
    expect(snapshot.root!.error).toBeUndefined();
    expect((snapshot.root!.props!.children as SnapshotNode).error).toBeDefined();
    engine.dispose();
  });

  test('@block/plot reads its panel props from inside the single mark', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/plot': {
        line_y: {
          from: { '@expr/data_table': [{ _ts: 1, y: 2 }] },
          x: '_ts',
          y: 'y',
          title: 'Latency',
        },
      },
    });
    const panel = panelOf(snapshot.root)!;
    const children = panel.props!.children as { title: SnapshotNode; body: SnapshotNode };
    expect(children.title.props).toMatchObject({ text: 'Latency' });
    expect(children.body.type).toBe('@element/plot');
    engine.dispose();
  });

  test('@block/arc reads its panel props from inside the shape tag', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/arc': {
        donut: { from: TREEMAP_DATA, group: 'a', value: 'v', title: 'Breakdown' },
      },
    });
    const panel = panelOf(snapshot.root)!;
    const children = panel.props!.children as { title: SnapshotNode; body: SnapshotNode };
    expect(children.title.props).toMatchObject({ text: 'Breakdown' });
    expect(children.body.type).toBe('@element/arc');
    engine.dispose();
  });

  test('@block/stat tightens the panel spacing, and the author still wins', async () => {
    const engine = await createTestEngine();
    const stat = { from: TREEMAP_DATA, value: 'v', title: 'Rows', series: false } as const;

    const defaulted = await renderAndSettle(engine, { '@block/stat': stat });
    expect(panelOf(defaulted.root)!.props).toMatchObject({ padding: 'md', gap: 'xs' });

    const overridden = await renderAndSettle(engine, {
      '@block/stat': { ...stat, padding: 'xl', gap: 'lg' },
    });
    expect(panelOf(overridden.root)!.props).toMatchObject({ padding: 'xl', gap: 'lg' });

    // Dropping the surface drops its inset, whatever the block would prefer.
    const bare = await renderAndSettle(engine, { '@block/stat': { ...stat, chrome: false } });
    expect(panelOf(bare.root)!.props).toMatchObject({ chrome: false, padding: 'none' });
    engine.dispose();
  });

  test('@block/panel honours chrome, like every viz block', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/panel': { chrome: false, '@block/text': 'Body' },
    });
    const panel = snapshot.root!.props!.children as SnapshotNode;
    expect(panel.props).toMatchObject({ chrome: false, padding: 'none' });
    engine.dispose();
  });

  test('@block/plot chrome: false inside the mark renders the plot bare', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/plot': {
        line_y: {
          from: { '@expr/data_table': [{ _ts: 1, y: 2 }] },
          x: '_ts',
          y: 'y',
          chrome: false,
        },
      },
    });
    const panel = panelOf(snapshot.root)!;
    expect(panel.props).toMatchObject({ chrome: false, padding: 'none' });
    expect((panel.props!.children as { body: SnapshotNode }).body.type).toBe('@element/plot');
    engine.dispose();
  });
});
