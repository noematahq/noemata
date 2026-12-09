import { BehaviorSubject } from 'rxjs';
import { describe, expect, test, vi } from 'vitest';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';
import { counted, countedExpression } from '../../testing/counted_expression.ts';
import contextReducer from '../context/context_reducer.ts';
import { textsOf } from '../../testing/snapshot_texts.ts';

describe('@block/foreach', () => {
  test('renders a block for each row in a static array', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stack': {
        direction: 'column',
        items: [
          {
            '@block/foreach': {
              fragment: {
                from: [{ name: 'Alice' }, { name: 'Bob' }],
                '@block/text': { text: { '@expr/handlebars': '{{row.name}}' } },
              },
            },
          },
        ],
      },
    });

    const children = snapshot.root?.props?.children as SnapshotNode[];
    expect(children).toHaveLength(2);
    expect(children[0].props).toMatchObject({ text: 'Alice' });
    expect(children[1].props).toMatchObject({ text: 'Bob' });
    engine.dispose();
  });

  test('injects index into context', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stack': {
        direction: 'column',
        items: [
          {
            '@block/foreach': {
              fragment: {
                from: ['a', 'b', 'c'],
                '@block/text': { text: { '@expr/handlebars': '{{index}}' } },
              },
            },
          },
        ],
      },
    });

    const children = snapshot.root?.props?.children as SnapshotNode[];
    expect(children).toHaveLength(3);
    expect(children[0].props).toMatchObject({ text: '0' });
    expect(children[1].props).toMatchObject({ text: '1' });
    expect(children[2].props).toMatchObject({ text: '2' });
    engine.dispose();
  });

  test('binds the row and index under the keys of an `as` map', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stack': {
        direction: 'column',
        items: [
          {
            '@block/foreach': {
              fragment: {
                from: [{ name: 'Alice' }, { name: 'Bob' }],
                as: { row: 'service', index: 'i' },
                '@block/text': {
                  text: { '@expr/handlebars': '{{i}}: {{service.name}}' },
                },
              },
            },
          },
        ],
      },
    });

    const children = snapshot.root?.props?.children as SnapshotNode[];
    expect(children).toHaveLength(2);
    expect(children[0].props).toMatchObject({ text: '0: Alice' });
    expect(children[1].props).toMatchObject({ text: '1: Bob' });
    engine.dispose();
  });

  test('renders nothing for empty array', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stack': {
        direction: 'column',
        items: [
          {
            '@block/foreach': {
              fragment: {
                from: [],
                '@block/text': { text: 'should not render' },
              },
            },
          },
        ],
      },
    });
    expect(snapshot.errorCount).toBe(0);
    expect(textsOf(snapshot)).toEqual([]);
    engine.dispose();
  });

  test('uses expression as data source', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          items: { '@expr/literal': [{ x: 1 }, { x: 2 }] },
        },
        block: {
          '@block/stack': {
            direction: 'column',
            items: [
              {
                '@block/foreach': {
                  fragment: {
                    from: { '@expr/get_context': 'items' },
                    '@block/text': { text: { '@expr/handlebars': '{{row.x}}' } },
                  },
                },
              },
            ],
          },
        },
      },
    });

    const children = snapshot.root?.props?.children as SnapshotNode[];
    expect(children).toHaveLength(2);
    expect(children[0].props).toMatchObject({ text: '1' });
    expect(children[1].props).toMatchObject({ text: '2' });
    engine.dispose();
  });

  test('reactively updates when binding changes', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('items', new BehaviorSubject([{ v: 'a' }]));

    await renderAndSettle(engine, {
      '@block/stack': {
        direction: 'column',
        items: [
          {
            '@block/foreach': {
              fragment: {
                from: { '@expr/get_context': 'items' },
                '@block/text': { text: { '@expr/handlebars': '{{row.v}}' } },
              },
            },
          },
        ],
      },
    });

    engine.getRootContext().setBindingValue('items', [{ v: 'x' }, { v: 'y' }]);
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();

    const children = snapshot.root?.props?.children as SnapshotNode[];
    expect(children).toHaveLength(2);
    expect(children[0].props).toMatchObject({ text: 'x' });
    expect(children[1].props).toMatchObject({ text: 'y' });
    engine.dispose();
  });

  test('renders one row for a plain object value', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stack': {
        direction: 'column',
        items: [
          {
            '@block/foreach': {
              fragment: {
                from: { name: 'solo' },
                '@block/text': { text: { '@expr/handlebars': '{{row.name}}' } },
              },
            },
          },
        ],
      },
    });

    const children = snapshot.root?.props?.children as SnapshotNode[];
    expect(children).toHaveLength(1);
    expect(children[0].props).toMatchObject({ text: 'solo' });
    engine.dispose();
  });

  // The `fragment` variant resolves to an `@element/fragment` with one child per
  // item. The other tests wrap it in a container (`@block/stack`) that inlines
  // those children; this is the bare-root case, where the snapshot keeps the
  // fragment node itself and every item stays under it.
  test('preserves all rendered items at the snapshot root', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/foreach': {
        fragment: {
          from: { '@expr/literal': [{ name: 'a' }, { name: 'b' }, { name: 'c' }] },
          '@block/text': { text: { '@expr/handlebars': '{{row.name}}' } },
        },
      },
    });
    expect(snapshot.errorCount).toBe(0);
    expect(textsOf(snapshot)).toEqual(['a', 'b', 'c']);
    engine.dispose();
  });
});

test('a changed item reaches its blocks without creating their expressions again', async () => {
  const tracked = countedExpression();
  const reduce = vi.spyOn(contextReducer, 'reduce');
  // Renders of an item's `@block/context`.
  const itemRenders = () =>
    reduce.mock.calls.filter(([props]) => props.extend && 'row' in props.extend).length;
  const engine = await createTestEngine(undefined, { '@expr/counted': tracked.type });
  try {
    engine.getRootContext().set('items', new BehaviorSubject([{ v: 'a' }, { v: 'b' }]));
    const snapshot = await renderAndSettle(engine, {
      '@block/foreach': {
        fragment: {
          from: { '@expr/get_context': 'items' },
          '@block/text': {
            text: counted({ '@expr/handlebars': '{{index}}:{{row.v}}' }),
          },
        },
      },
    });
    expect(textsOf(snapshot)).toEqual(['0:a', '1:b']);
    expect(tracked.log).toEqual({ created: 2, subscribed: 2 });
    const initialRenders = itemRenders();

    engine.getRootContext().setBindingValue('items', [{ v: 'x' }, { v: 'b' }]);
    await engine.waitUntilSettled();
    expect(textsOf(engine.buildSnapshot())).toEqual(['0:x', '1:b']);
    expect(tracked.log).toEqual({ created: 2, subscribed: 2 });
    expect(itemRenders()).toBe(initialRenders);

    // Only the added index creates an expression and renders its context.
    engine.getRootContext().setBindingValue('items', [{ v: 'x' }, { v: 'b' }, { v: 'c' }]);
    await engine.waitUntilSettled();
    expect(textsOf(engine.buildSnapshot())).toEqual(['0:x', '1:b', '2:c']);
    expect(tracked.log).toEqual({ created: 3, subscribed: 3 });
    expect(itemRenders()).toBe(initialRenders + 1);

    engine.getRootContext().setBindingValue('items', [{ v: 'y' }]);
    await engine.waitUntilSettled();
    expect(textsOf(engine.buildSnapshot())).toEqual(['0:y']);
    expect(tracked.log).toEqual({ created: 3, subscribed: 3 });
  } finally {
    engine.dispose();
    reduce.mockRestore();
  }
});

test('a keyed item keeps its expressions when its row moves to another index', async () => {
  const tracked = countedExpression();
  const engine = await createTestEngine(undefined, { '@expr/counted': tracked.type });
  try {
    engine.getRootContext().set('items', new BehaviorSubject([{ id: 'a' }, { id: 'b' }]));
    const snapshot = await renderAndSettle(engine, {
      '@block/foreach': {
        fragment: {
          from: { '@expr/get_context': 'items' },
          key: 'id',
          '@block/text': {
            text: counted({ '@expr/handlebars': '{{index}}:{{row.id}}' }),
          },
        },
      },
    });
    expect(textsOf(snapshot)).toEqual(['0:a', '1:b']);
    expect(tracked.log).toEqual({ created: 2, subscribed: 2 });

    // `b` moves to index 0 and keeps its expression; `a` is disposed.
    engine.getRootContext().setBindingValue('items', [{ id: 'b' }]);
    await engine.waitUntilSettled();
    expect(textsOf(engine.buildSnapshot())).toEqual(['0:b']);
    expect(tracked.log).toEqual({ created: 2, subscribed: 2 });

    // `c` takes index 0 as a new item, and `b` keeps its expression at index 1.
    engine.getRootContext().setBindingValue('items', [{ id: 'c' }, { id: 'b' }]);
    await engine.waitUntilSettled();
    expect(textsOf(engine.buildSnapshot())).toEqual(['0:c', '1:b']);
    expect(tracked.log).toEqual({ created: 3, subscribed: 3 });
  } finally {
    engine.dispose();
  }
});

test('keyed items are an array in their order, in a list and in a single child position', async () => {
  const engine = await createTestEngine();
  const keyed = {
    '@block/foreach': {
      fragment: {
        from: [{ id: 'b' }, { id: '1' }, { id: 'a/b' }],
        key: 'id',
        '@block/text': { text: { '@expr/handlebars': '{{row.id}}' } },
      },
    },
  };
  try {
    const inList = await renderAndSettle(engine, {
      '@block/stack': { direction: 'column', items: [keyed] },
    });
    expect(inList.errorCount).toBe(0);
    expect(inList.root?.props?.children).toHaveLength(3);
    expect(textsOf(inList)).toEqual(['b', '1', 'a/b']);

    const single = await renderAndSettle(engine, { '@block/box': { block: keyed } });
    expect(single.errorCount).toBe(0);
    expect(single.root?.props?.children).toHaveLength(3);
    expect(textsOf(single)).toEqual(['b', '1', 'a/b']);
  } finally {
    engine.dispose();
  }
});

test.each([
  { name: 'a repeated key value', rows: [{ id: 'a' }, { id: 'a' }] },
  { name: 'a missing key value', rows: [{ id: 'a' }, { name: 'b' }] },
])('$name is an error', async ({ rows }) => {
  const engine = await createTestEngine();
  try {
    const snapshot = await renderAndSettle(engine, {
      '@block/foreach': {
        fragment: { from: rows, key: 'id', '@block/text': { text: 'item' } },
      },
    });
    expect(snapshot.errorCount).toBe(1);
  } finally {
    engine.dispose();
  }
});

test('replaces the child template without changing the collection', async () => {
  const engine = await createTestEngine();
  const each = ['a', 'b'];
  try {
    const render = (text: string) =>
      renderAndSettle(engine, {
        '@block/foreach': { fragment: { from: each, '@block/text': { text } } },
      });
    expect(textsOf(await render('before'))).toEqual(['before', 'before']);
    expect(textsOf(await render('after'))).toEqual(['after', 'after']);
  } finally {
    engine.dispose();
  }
});

/** The `type` and `props` of a snapshot node, with its children replaced by their count. */
function shapeOf(node: SnapshotNode | null | undefined): unknown {
  if (!node) {
    return null;
  }
  const { children, ...props } = (node.props ?? {}) as Record<string, unknown>;
  return { type: node.type, props, children: Array.isArray(children) ? children.length : 0 };
}

describe('@block/foreach containers', () => {
  const ROWS = { '@expr/literal': [{ name: 'a' }, { name: 'b' }, { name: 'c' }] };
  const TEXT = { '@block/text': { text: { '@expr/handlebars': '{{row.name}}' } } };

  test('the column variant renders one item per row with its container props', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/foreach': { column: { from: ROWS, gap: 'xs', ...TEXT } },
    });
    expect(snapshot.errorCount).toBe(0);
    expect(textsOf(snapshot)).toEqual(['a', 'b', 'c']);
    expect(shapeOf(snapshot.root)).toMatchObject({
      type: '@element/stack',
      props: { direction: 'column', gap: 'xs' },
      children: 3,
    });
    engine.dispose();
  });

  test('the grid variant renders one cell per row with the spans of `item`', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/foreach': {
        grid: { from: ROWS, cols: 3, item: { cols: 1, rows: 2, ...TEXT } },
      },
    });
    expect(snapshot.errorCount).toBe(0);
    expect(textsOf(snapshot)).toEqual(['a', 'b', 'c']);
    const cells = snapshot.root?.props?.children as SnapshotNode[];
    expect(cells.map((cell) => [cell.type, cell.props?.cols, cell.props?.rows])).toEqual([
      ['@element/grid_item', 1, 2],
      ['@element/grid_item', 1, 2],
      ['@element/grid_item', 1, 2],
    ]);
    engine.dispose();
  });

  test('a bare name reads the context table of that name', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: { rows: { '@expr/data_table': ROWS } },
        block: { '@block/foreach': { row: { from: 'rows', ...TEXT } } },
      },
    });
    expect(snapshot.errorCount).toBe(0);
    expect(textsOf(snapshot)).toEqual(['a', 'b', 'c']);
    engine.dispose();
  });

  test('a string `as` binds only the row', async () => {
    const reduce = vi.spyOn(contextReducer, 'reduce');
    const engine = await createTestEngine();
    try {
      const snapshot = await renderAndSettle(engine, {
        '@block/foreach': {
          column: {
            from: ROWS,
            as: 'entry',
            '@block/text': { text: { '@expr/handlebars': '{{entry.name}}' } },
          },
        },
      });
      expect(textsOf(snapshot)).toEqual(['a', 'b', 'c']);
      const boundKeys = reduce.mock.calls.map(([props]) => Object.keys(props.extend ?? {}));
      expect(boundKeys).toContainEqual(['entry']);
      expect(boundKeys.flat()).not.toContain('index');
    } finally {
      engine.dispose();
      reduce.mockRestore();
    }
  });

  test('an expression returning scalars binds each scalar as the row', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/foreach': {
        fragment: {
          from: { '@expr/literal': ['x', 'y'] },
          '@block/text': { text: { '@expr/handlebars': '{{row}}' } },
        },
      },
    });
    expect(textsOf(snapshot)).toEqual(['x', 'y']);
    engine.dispose();
  });
});
