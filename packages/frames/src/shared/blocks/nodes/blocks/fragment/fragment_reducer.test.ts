import { describe, expect, test } from 'vitest';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { textsOf } from '../../testing/snapshot_texts.ts';

describe('@block/fragment', () => {
  test('null children produces no output', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stack': {
        direction: 'column',
        items: [{ '@block/fragment': null }],
      },
    });
    expect(snapshot.root!.type).toBe('@element/stack');
    expect(snapshot.root!.props!.children).toBeNull();
    engine.dispose();
  });

  test('single child passthrough', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/fragment': { '@block/text': 'Hello' },
    });
    expect(snapshot.root!.type).toBe('@element/text');
    expect(snapshot.root!.props).toMatchObject({ text: 'Hello' });
    engine.dispose();
  });

  test('array children passthrough', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stack': {
        direction: 'column',
        items: [
          {
            '@block/fragment': [{ '@block/text': 'First' }, { '@block/text': 'Second' }],
          },
        ],
      },
    });
    expect(snapshot.root!.type).toBe('@element/stack');
    const children = snapshot.root!.props!.children as unknown[];
    expect(children).toHaveLength(2);
    engine.dispose();
  });

  test('keyed child { key, value }', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/fragment': { key: 'myKey', value: { '@block/text': 'Keyed' } },
    });
    // Fragment with a keyed child produces a record, snapshot collapses
    // the fragment — the single child in the record becomes the root.
    expect(snapshot.root!.type).toBe('@element/text');
    expect(snapshot.root!.props).toMatchObject({ text: 'Keyed' });
    engine.dispose();
  });

  test('record children passthrough', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stack': {
        direction: 'column',
        items: [
          {
            '@block/fragment': {
              first: { '@block/text': 'A' },
              second: { '@block/text': 'B' },
            },
          },
        ],
      },
    });
    expect(snapshot.root!.type).toBe('@element/stack');
    // Record children from a fragment are inlined
    const children = snapshot.root!.props!.children;
    expect(children).toBeDefined();
    engine.dispose();
  });

  test('an id with an inline child declares the node id and renders the child', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stack': {
        direction: 'column',
        items: [{ '@block/fragment': { id: 'kpi_row', '@block/text': 'a' } }],
      },
    });
    expect(snapshot.errorCount).toBe(0);
    expect(textsOf(snapshot)).toEqual(['a']);
    expect(engine.resolveNodeIdById('kpi_row')).toBeDefined();
    engine.dispose();
  });

  test('an id with a `block` child declares the node id and renders the child', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stack': {
        direction: 'column',
        items: [{ '@block/fragment': { id: 'kpi_row', block: { '@block/text': 'a' } } }],
      },
    });
    expect(snapshot.errorCount).toBe(0);
    expect(textsOf(snapshot)).toEqual(['a']);
    expect(engine.resolveNodeIdById('kpi_row')).toBeDefined();
    engine.dispose();
  });

  test('a record child keyed "id" stays a child, not a declared id', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stack': {
        direction: 'column',
        items: [{ '@block/fragment': { id: { '@block/text': 'a' } } }],
      },
    });
    expect(snapshot.errorCount).toBe(0);
    expect(textsOf(snapshot)).toEqual(['a']);
    expect(engine.listNodeIds()).toEqual([]);
    engine.dispose();
  });

  // The passthrough tests above wrap the fragment in a container (`@block/stack`)
  // that inlines its children; this is the bare-root case, where there is no
  // parent array to inline into and the snapshot keeps the `@element/fragment`
  // node itself.
  test('preserves all children when rendered at the snapshot root', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/fragment': [{ '@block/text': 'a' }, { '@block/text': 'b' }, { '@block/text': 'c' }],
    });
    expect(snapshot.errorCount).toBe(0);
    expect(textsOf(snapshot)).toEqual(['a', 'b', 'c']);
    engine.dispose();
  });
});
