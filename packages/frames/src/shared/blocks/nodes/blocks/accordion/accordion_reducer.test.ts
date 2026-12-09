import { describe, expect, test } from 'vitest';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

interface SnapshotNode {
  type: string;
  props?: Record<string, unknown>;
}

/** Each item's slots as the text of its `@element/text`, or the element type otherwise. */
function serializeSlots(children: unknown): Record<string, Record<string, string>> {
  return Object.fromEntries(
    Object.entries(children as Record<string, Record<string, SnapshotNode>>).map(([key, slots]) => [
      key,
      Object.fromEntries(
        Object.entries(slots).map(([slot, node]) => [
          slot,
          node.type === '@element/text' ? String(node.props!.text) : node.type,
        ]),
      ),
    ]),
  );
}

describe('@block/accordion', () => {
  test('renders items from array form with all content keyed by id', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/accordion': {
        items: [
          { key: 'a', title: 'Panel A', '@block/text': 'Content A' },
          { key: 'b', title: 'Panel B', '@block/text': 'Content B' },
        ],
      },
    });

    expect(snapshot.root!.type).toBe('@element/accordion');
    expect(snapshot.root!.props!.items).toEqual([{ key: 'a' }, { key: 'b' }]);
    expect(serializeSlots(snapshot.root!.props!.children)).toEqual({
      a: { title: 'Panel A', body: 'Content A' },
      b: { title: 'Panel B', body: 'Content B' },
    });
    engine.dispose();
  });

  test('defaults keys to the array index when omitted', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/accordion': {
        items: [
          { title: 'First', '@block/text': 'Content A' },
          { title: 'Second', '@block/text': 'Content B' },
        ],
      },
    });

    expect(snapshot.root!.props!.items).toEqual([{ key: '0' }, { key: '1' }]);
    // Numeric-string keys must still resolve their content (regression: a `'0'`
    // record key once collided with the engine's positional path key).
    expect(serializeSlots(snapshot.root!.props!.children)).toEqual({
      '0': { title: 'First', body: 'Content A' },
      '1': { title: 'Second', body: 'Content B' },
    });
    engine.dispose();
  });

  test('derives keys from record form', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/accordion': {
        items: {
          general: { title: 'General', '@block/text': 'General settings' },
          advanced: { title: 'Advanced', '@block/text': 'Advanced options' },
        },
      },
    });

    expect(snapshot.root!.props!.items).toEqual([{ key: 'general' }, { key: 'advanced' }]);
    engine.dispose();
  });

  test('defaults to multiple, with every panel open', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/accordion': {
        items: [
          { key: 'a', title: 'Panel A', '@block/text': 'Content A' },
          { key: 'b', title: 'Panel B', '@block/text': 'Content B' },
        ],
      },
    });

    expect(snapshot.root!.props!.multiple).toBe(true);
    expect(snapshot.root!.props!.value).toEqual(['a', 'b']);
    engine.dispose();
  });

  test('opens only the first panel in single mode', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/accordion': {
        multiple: false,
        items: [
          { key: 'a', title: 'Panel A', '@block/text': 'Content A' },
          { key: 'b', title: 'Panel B', '@block/text': 'Content B' },
        ],
      },
    });

    expect(snapshot.root!.props!.multiple).toBe(false);
    expect(snapshot.root!.props!.value).toEqual(['a']);
    engine.dispose();
  });

  test('renders title props and asides in the item header', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/accordion': {
        items: [
          {
            key: 'a',
            title: { text: 'create', weight: 'bold' },
            aside: { '@block/text': '3 queries' },
            '@block/text': 'Content A',
          },
          { key: 'b', title: { '@expr/literal': 'Panel B' }, '@block/text': 'Content B' },
        ],
      },
    });

    expect(serializeSlots(snapshot.root!.props!.children)).toEqual({
      a: { title: 'create', aside: '3 queries', body: 'Content A' },
      b: { title: 'Panel B', body: 'Content B' },
    });
    engine.dispose();
  });

  test('opens the items whose open resolves to true', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/accordion': {
        items: [
          { key: 'a', title: 'Panel A', open: false, '@block/text': 'Content A' },
          { key: 'b', title: 'Panel B', '@block/text': 'Content B' },
          { key: 'c', title: 'Panel C', open: { '@expr/literal': false }, '@block/text': 'C' },
        ],
      },
    });

    expect(snapshot.root!.props!.value).toEqual(['b']);
    engine.dispose();
  });

  test('keeps a toggle until the authored open state changes', async () => {
    const engine = await createTestEngine();
    const block = (open: boolean) => ({
      '@block/accordion': {
        items: [
          { key: 'a', title: 'Panel A', open, '@block/text': 'Content A' },
          { key: 'b', title: 'Panel B', '@block/text': 'Content B' },
        ],
      },
    });
    let snapshot = await renderAndSettle(engine, block(false));
    const setValue = snapshot.root!.props!.setValue as (value: string[]) => void;
    setValue(['a', 'b']);
    snapshot = await renderAndSettle(engine, block(false));
    expect(snapshot.root!.props!.value).toEqual(['a', 'b']);

    snapshot = await renderAndSettle(engine, block(true));
    expect(snapshot.root!.props!.value).toEqual(['a', 'b']);

    // The toggle was dropped when `open` changed, so it doesn't return.
    snapshot = await renderAndSettle(engine, block(false));
    expect(snapshot.root!.props!.value).toEqual(['b']);
    engine.dispose();
  });
});
