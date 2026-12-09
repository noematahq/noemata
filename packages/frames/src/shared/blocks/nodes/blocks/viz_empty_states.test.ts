import { describe, expect, test } from 'vitest';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { createTestEngine, renderUnwrappedAndSettle } from '../testing/create_test_engine.ts';
import type { Snapshot } from '../../runtime/snapshot.ts';

/**
 * The four visualization families that gained an authored `empty` state. Each
 * renders a default empty state already; what is checked here is that the
 * authored one reaches the element, that the CTA block is mounted **only** when
 * the result is actually empty (so its queries stay unrun otherwise), and that
 * each family's own emptiness verdict is the right one — a hierarchy with no
 * children, a graph with no vertices, a waterfall with no spans.
 */

const NO_ROWS = { '@expr/data_table': [] };

const EMPTY_BLOCKS: Record<string, (empty: unknown) => Block> = {
  arc: (empty) =>
    ({ '@block/arc': { pie: { from: NO_ROWS, group: 'g', value: 'v', empty } } }) as never,
  treemap: (empty) =>
    ({ '@block/treemap': { from: NO_ROWS, group: 'g', value: 'v', empty } }) as never,
  graph: (empty) =>
    ({ '@block/graph': { from: NO_ROWS, source: 's', target: 't', empty } }) as never,
  waterfall: (empty) =>
    ({
      '@block/waterfall': { from: NO_ROWS, x1: 'a', x2: 'b', y: 'y', label: 'l', empty },
    }) as never,
};

const POPULATED_BLOCKS: Record<string, (empty: unknown) => Block> = {
  arc: (empty) =>
    ({
      '@block/arc': {
        pie: { from: { '@expr/data_table': [{ g: 'a', v: 1 }] }, group: 'g', value: 'v', empty },
      },
    }) as never,
  treemap: (empty) =>
    ({
      '@block/treemap': {
        from: { '@expr/data_table': [{ g: 'a', v: 1 }] },
        group: 'g',
        value: 'v',
        empty,
      },
    }) as never,
  graph: (empty) =>
    ({
      '@block/graph': {
        from: { '@expr/data_table': [{ s: 'a', t: 'b' }] },
        source: 's',
        target: 't',
        empty,
      },
    }) as never,
  waterfall: (empty) =>
    ({
      '@block/waterfall': {
        from: { '@expr/data_table': [{ a: 0, b: 1, y: 'span', l: 'span' }] },
        x1: 'a',
        x2: 'b',
        y: 'y',
        label: 'l',
        empty,
      },
    }) as never,
};

const NAMES = Object.keys(EMPTY_BLOCKS);

/**
 * The reduced `@element/empty` node's props, or `undefined` while the block has
 * data — its presence is the emptiness verdict.
 */
function emptyOf(snapshot: Snapshot) {
  const children = (snapshot.root!.props!.children ?? {}) as {
    empty?: { props?: Record<string, unknown> };
  };
  return children.empty?.props;
}

describe('authored empty states', () => {
  test.each(NAMES)('%s: an empty result carries the authored message', async (name) => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      EMPTY_BLOCKS[name]('Nothing in this window.'),
    );
    expect(emptyOf(snapshot)).toMatchObject({ message: 'Nothing in this window.' });
    engine.dispose();
  });

  test.each(NAMES)("%s: no `empty` authored falls back to the block's own line", async (name) => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, EMPTY_BLOCKS[name](undefined));
    // Which line is the block's business; that there is one is the point.
    expect(emptyOf(snapshot)).toMatchObject({ message: expect.any(String) });
    engine.dispose();
  });

  test.each(NAMES)('%s: the block arm mounts only when empty', async (name) => {
    const cta = { '@block/text': 'Connect a source' };

    const engine = await createTestEngine();
    const empty = await renderUnwrappedAndSettle(engine, EMPTY_BLOCKS[name](cta));
    // The block arm carries no message, so the block's own line stands in.
    expect(emptyOf(empty)).toMatchObject({ message: expect.any(String) });
    expect((emptyOf(empty) as { children?: { block?: unknown } }).children?.block).toBeTruthy();
    engine.dispose();

    // Presence of the empty state *is* the verdict, so a populated block has none.
    const populated = await createTestEngine();
    const withRows = await renderUnwrappedAndSettle(populated, POPULATED_BLOCKS[name](cta));
    expect(emptyOf(withRows)).toBeUndefined();
    populated.dispose();
  });
});
