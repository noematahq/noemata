import { describe, expect, test } from 'vitest';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import { createPreloadedEngine } from '../nodes/testing/create_preloaded_engine.ts';
import { renderAndSettle } from '../nodes/testing/create_test_engine.ts';
import { serializeSnapshot } from '../nodes/testing/snapshot_serializer.ts';
import type { SnapshotNode } from './snapshot.ts';

/**
 * Strip non-structural metadata (`debug`, stable `id`) from a snapshot for
 * cleaner assertions.
 */
function stripDebug(node: SnapshotNode | null): unknown {
  return serializeSnapshot(node, { id: false });
}

/** A block that delegates to a two-child fragment, and the leaf it repeats. */
const DELEGATED_FRAGMENT_BLOCKS = {
  '@block/alias': () => ({
    '@block/fragment': {
      children: [{ '@block/text': { text: 'X' } }, { '@block/text': { text: 'Y' } }],
    },
  }),
  '@block/text': (props: Record<string, unknown>) => ({
    '@element/text': { content: props['text'] },
  }),
};

describe('Engine rendering', () => {
  test('renders a single block', async () => {
    const engine = await createPreloadedEngine({
      '@block/text': (props) => ({ '@element/text': { content: props['text'] } }),
    });
    const snapshot = await renderAndSettle(engine, {
      '@block/text': { text: 'Hello' },
    });

    expect(stripDebug(snapshot.root)).toEqual({
      type: '@element/text',
      props: { content: 'Hello' },
    });
    expect(snapshot.errorCount).toBe(0);
    expect(snapshot.settled).toBe(true);

    engine.dispose();
  });

  test('renders nested blocks (children as array)', async () => {
    const engine = await createPreloadedEngine({
      '@block/panel': (props) => ({
        '@element/panel': {
          title: props['title'],
          children: props['items'] as AbstractBlock[],
        },
      }),
      '@block/text': (props) => ({
        '@element/text': { content: props['text'] },
      }),
    });
    const snapshot = await renderAndSettle(engine, {
      '@block/panel': {
        title: 'My Panel',
        items: [{ '@block/text': { text: 'A' } }, { '@block/text': { text: 'B' } }],
      },
    });

    expect(snapshot.root!.type).toBe('@element/panel');
    expect(snapshot.root!.props).toMatchObject({ title: 'My Panel' });
    expect(snapshot.root!.props!.children as SnapshotNode[]).toHaveLength(2);

    engine.dispose();
  });

  test('renders named children (record)', async () => {
    const engine = await createPreloadedEngine({
      '@block/layout': (props) => ({
        '@element/layout': {
          children: props['slots'] as Record<string, AbstractBlock>,
        },
      }),
      '@block/text': (props) => ({
        '@element/text': { content: props['text'] },
      }),
    });
    const snapshot = await renderAndSettle(engine, {
      '@block/layout': {
        slots: {
          header: { '@block/text': { text: 'Header' } },
          body: { '@block/text': { text: 'Body' } },
        },
      },
    });

    const children = snapshot.root!.props!.children as Record<string, SnapshotNode>;
    expect(children).toHaveProperty('header');
    expect(children).toHaveProperty('body');

    engine.dispose();
  });

  test('resolves a record child keyed "0" without collapsing to a single node', async () => {
    // Regression: a record key of `'0'` collided with the positional path key
    // `normalizeChildren` assigns a single root block, so the whole record was
    // mistaken for one node and every entry but the first was dropped.
    const engine = await createPreloadedEngine({
      '@block/layout': (props) => ({
        '@element/layout': {
          children: props['slots'] as Record<string, AbstractBlock>,
        },
      }),
      '@block/text': (props) => ({
        '@element/text': { content: props['text'] },
      }),
    });
    const snapshot = await renderAndSettle(engine, {
      '@block/layout': {
        slots: {
          '0': { '@block/text': { text: 'Zero' } },
          '1': { '@block/text': { text: 'One' } },
        },
      },
    });

    const children = snapshot.root!.props!.children as Record<string, SnapshotNode>;
    expect(Object.keys(children)).toEqual(['0', '1']);
    expect(children['0'].props).toMatchObject({ content: 'Zero' });
    expect(children['1'].props).toMatchObject({ content: 'One' });

    engine.dispose();
  });

  test('handles null result', async () => {
    const engine = await createPreloadedEngine({
      '@block/empty': () => null,
    });
    const snapshot = await renderAndSettle(engine, { '@block/empty': {} });

    expect(snapshot.root).not.toBeNull();
    expect(snapshot.root!.props).toBeNull();

    engine.dispose();
  });

  test('handles block delegation as child (element is null)', async () => {
    const engine = await createPreloadedEngine({
      '@block/alias': () => ({ '@block/text': { text: 'Delegated' } }),
      '@block/text': (props) => ({ '@element/text': { content: props['text'] } }),
    });
    const snapshot = await renderAndSettle(engine, { '@block/alias': {} });

    // Delegation: transparent — root IS the delegate
    expect(snapshot.root!.type).toBe('@element/text');
    expect(snapshot.root!.props).toEqual({ content: 'Delegated' });

    engine.dispose();
  });

  test('fragment collapses into parent children (array)', async () => {
    const engine = await createPreloadedEngine({
      '@block/row': (props) => ({
        '@element/row': {
          children: props['items'] as AbstractBlock[],
        },
      }),
      '@block/text': (props) => ({
        '@element/text': { content: props['text'] },
      }),
    });
    const snapshot = await renderAndSettle(engine, {
      '@block/row': {
        items: [
          {
            '@block/fragment': {
              children: [{ '@block/text': { text: 'A' } }, { '@block/text': { text: 'B' } }],
            },
          },
          { '@block/text': { text: 'C' } },
        ],
      },
    });

    // The fragment should be collapsed: parent sees 3 children, not 2
    const children = snapshot.root!.props!.children as SnapshotNode[];
    expect(children).toHaveLength(3);
    expect(children[0].props).toEqual({ content: 'A' });
    expect(children[1].props).toEqual({ content: 'B' });
    expect(children[2].props).toEqual({ content: 'C' });

    engine.dispose();
  });

  test('fragment as delegation target keeps every child at the root', async () => {
    const engine = await createPreloadedEngine(DELEGATED_FRAGMENT_BLOCKS);
    const snapshot = await renderAndSettle(engine, { '@block/alias': {} });

    // Delegation → fragment → two children. The root takes a single node, so
    // the fragment stays as that node with both children under it.
    expect(stripDebug(snapshot.root)).toEqual({
      type: '@element/fragment',
      props: {
        children: [
          { type: '@element/text', props: { content: 'X' } },
          { type: '@element/text', props: { content: 'Y' } },
        ],
      },
    });

    engine.dispose();
  });

  test('fragment reached through delegation inlines into a parent slot', async () => {
    const engine = await createPreloadedEngine({
      ...DELEGATED_FRAGMENT_BLOCKS,
      '@block/wrapper': (props) => ({
        '@element/wrapper': { children: props['slots'] as Record<string, AbstractBlock> },
      }),
    });
    const snapshot = await renderAndSettle(engine, {
      '@block/wrapper': { slots: { body: { '@block/alias': {} } } },
    });

    // The slot takes any shape, so the fragment inlines there exactly as a
    // directly authored one does: the walk passes through the delegating block
    // in between.
    expect(stripDebug(snapshot.root)).toEqual({
      type: '@element/wrapper',
      props: {
        children: {
          body: [
            { type: '@element/text', props: { content: 'X' } },
            { type: '@element/text', props: { content: 'Y' } },
          ],
        },
      },
    });

    engine.dispose();
  });

  test('fragment with record children', async () => {
    const engine = await createPreloadedEngine({
      '@block/wrapper': (props) => ({
        '@element/wrapper': {
          children: props['slots'] as Record<string, AbstractBlock>,
        },
      }),
      '@block/text': (props) => ({
        '@element/text': { content: props['text'] },
      }),
    });
    const snapshot = await renderAndSettle(engine, {
      '@block/wrapper': {
        slots: {
          main: {
            '@block/fragment': {
              children: {
                header: { '@block/text': { text: 'H' } },
                body: { '@block/text': { text: 'B' } },
              },
            },
          },
        },
      },
    });

    // Fragment with record children: preserved at the fragment's key,
    // NOT spread into the parent record.
    const children = snapshot.root!.props!.children as Record<string, Record<string, SnapshotNode>>;
    expect(children['main']['header'].props).toEqual({ content: 'H' });
    expect(children['main']['body'].props).toEqual({ content: 'B' });

    engine.dispose();
  });

  test('fragment with no children', async () => {
    const engine = await createPreloadedEngine({
      '@block/row': (props) => ({
        '@element/row': {
          children: props['items'] as AbstractBlock[],
        },
      }),
      '@block/text': (props) => ({
        '@element/text': { content: props['text'] },
      }),
    });
    const snapshot = await renderAndSettle(engine, {
      '@block/row': {
        items: [{ '@block/fragment': {} }, { '@block/text': { text: 'only' } }],
      },
    });

    // Empty fragment is skipped, only the text child remains
    const children = snapshot.root!.props!.children as SnapshotNode[];
    expect(children).toHaveLength(1);
    expect(children[0].props).toEqual({ content: 'only' });

    engine.dispose();
  });
});
