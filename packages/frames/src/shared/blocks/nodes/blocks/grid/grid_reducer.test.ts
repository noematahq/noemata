import { describe, expect, test } from 'vitest';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

describe('@block/grid', () => {
  test('renders with array shorthand', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/grid': [{ '@block/text': 'Cell 1' }, { '@block/text': 'Cell 2' }],
    });
    expect(snapshot.root!.type).toBe('@element/grid');
    // rowHeight defaults so the grid is always fixed-height (no auto/content rows).
    expect(snapshot.root!.props).toMatchObject({ cols: 2, gap: 'md', rowHeight: '26r' });
    const children = (snapshot.root!.props as { children: { type: string }[] }).children;
    expect(children).toHaveLength(2);
    expect(children[0]!.type).toBe('@element/grid_item');
    engine.dispose();
  });

  test('renders with explicit cols, gap, and rowHeight', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/grid': {
        cols: 6,
        gap: 'lg',
        row_height: '12r',
        items: [
          { cols: 3, rows: 2, '@block/text': 'A' },
          { cols: 3, rows: 2, '@block/text': 'B' },
        ],
      },
    });
    expect(snapshot.root!.props).toMatchObject({ cols: 6, gap: 'lg', rowHeight: '12r' });
    const children = (
      snapshot.root!.props as { children: { props: { cols: number; rows: number } }[] }
    ).children;
    expect(children[0]!.props).toMatchObject({ cols: 3, rows: 2 });
    expect(children[1]!.props).toMatchObject({ cols: 3, rows: 2 });
    engine.dispose();
  });

  test('forwards explicit x and y on grid items', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/grid': {
        cols: 12,
        items: [{ x: 3, y: 5, cols: 6, rows: 2, '@block/text': 'Placed' }],
      },
    });
    const children = (snapshot.root!.props as { children: { props: { x: number; y: number } }[] })
      .children;
    expect(children[0]!.props).toMatchObject({ x: 3, y: 5 });
    engine.dispose();
  });

  test('omits x/y for auto-placed items but applies default spans', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/grid': [{ '@block/text': 'auto' }],
    });
    const itemProps = (snapshot.root!.props as { children: { props: Record<string, unknown> }[] })
      .children[0]!.props;
    expect(itemProps).not.toHaveProperty('x');
    expect(itemProps).not.toHaveProperty('y');
    // Default spans are resolved in the reducer: cols 1, rows 2.
    expect(itemProps).toMatchObject({ cols: 1, rows: 2 });
    engine.dispose();
  });

  test('applies defaultCols and defaultRows to items that omit spans', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/grid': {
        cols: 12,
        default_cols: 4,
        default_rows: 3,
        items: [{ '@block/text': 'A' }, { cols: 6, '@block/text': 'B' }],
      },
    });
    const children = (snapshot.root!.props as { children: { props: Record<string, unknown> }[] })
      .children;
    // A inherits both defaults; B keeps its explicit cols but inherits default_rows.
    expect(children[0]!.props).toMatchObject({ cols: 4, rows: 3 });
    expect(children[1]!.props).toMatchObject({ cols: 6, rows: 3 });
    engine.dispose();
  });

  test('nests @block/grid inside a grid cell', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/grid': {
        cols: 12,
        items: [
          {
            cols: 6,
            rows: 4,
            '@block/grid': {
              cols: 6,
              items: [{ cols: 3, rows: 2, '@block/text': 'inner' }],
            },
          },
        ],
      },
    });
    const outerItem = (snapshot.root!.props as { children: { type: string; props: unknown }[] })
      .children[0]!;
    expect(outerItem.type).toBe('@element/grid_item');
    const inner = (outerItem.props as { children: { type: string } }).children;
    expect(inner.type).toBe('@element/grid');
    engine.dispose();
  });
});
