import { BehaviorSubject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

describe('@block/stack', () => {
  test('renders children in column direction', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stack': {
        direction: 'column',
        items: [{ '@block/text': 'first' }, { '@block/text': 'second' }],
      },
    });

    expect(snapshot.root!.type).toBe('@element/stack');
    expect(snapshot.root!.props!.direction).toBe('column');
    expect(snapshot.root!.props!.children).toHaveLength(2);
    engine.dispose();
  });

  test('renders with explicit row direction', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stack': {
        direction: 'row',
        items: [{ '@block/text': 'left' }, { '@block/text': 'right' }],
      },
    });

    expect(snapshot.root!.props!.direction).toBe('row');
    expect(snapshot.root!.props!.children).toHaveLength(2);
    engine.dispose();
  });

  test('passes gap to element', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stack': {
        direction: 'column',
        gap: 'md',
        items: [{ '@block/text': 'a' }],
      },
    });

    expect(snapshot.root!.props!.gap).toBe('md');
    engine.dispose();
  });

  test('marks a column that holds a progress block as sharing its columns', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stack': {
        direction: 'column',
        items: [{ '@block/text': 'Disk' }, { '@block/progress': { value: 0.5 } }],
      },
    });
    const row = await renderAndSettle(engine, {
      '@block/stack': { direction: 'row', items: [{ '@block/progress': { value: 0.5 } }] },
    });

    expect(snapshot.root!.props!.tracked).toBe(true);
    expect(row.root!.props!.tracked).toBeUndefined();
    engine.dispose();
  });

  test('accepts a 2xs gap in a row and rejects it in a column', async () => {
    const engine = await createTestEngine(undefined, undefined, () => {});
    const row = await renderAndSettle(engine, {
      '@block/stack': { direction: 'row', gap: '2xs', items: [{ '@block/text': 'a' }] },
    });
    const column = await renderAndSettle(engine, {
      '@block/stack': { direction: 'column', gap: '2xs', items: [{ '@block/text': 'a' }] },
    });

    expect(row.root!.props!.gap).toBe('2xs');
    expect(column.errorCount).toBeGreaterThan(0);
    engine.dispose();
  });

  test('passes padding to element', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stack': {
        direction: 'column',
        padding: 'lg',
        items: [{ '@block/text': 'a' }],
      },
    });

    expect(snapshot.root!.props!.padding).toBe('lg');
    engine.dispose();
  });

  test('passes width/height dimensions to element', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stack': {
        direction: 'column',
        height: '24r',
        width: 'fill',
        items: [{ '@block/text': 'a' }],
      },
    });

    expect(snapshot.root!.props).toMatchObject({ height: '24r', width: 'fill' });
    engine.dispose();
  });

  test('passes align_items and justify_content to element', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stack': {
        direction: 'row',
        align_items: 'center',
        justify_content: 'end',
        items: [{ '@block/text': 'a' }],
      },
    });

    expect(snapshot.root!.props).toMatchObject({ alignItems: 'center', justifyContent: 'end' });
    engine.dispose();
  });

  /**
   * The layout props resolve like `gap`/`padding` already did, so one list can
   * reflow for a density or orientation control without restating the stack.
   */
  test('resolves expression-valued layout props', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('density', new BehaviorSubject('compact'));

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          align: {
            '@expr/case': {
              lookup: {
                from: { '@expr/get': 'density' },
                cases: { compact: 'center' },
                default: 'start',
              },
            },
          },
        },
        '@block/stack': {
          direction: 'row',
          width: { '@expr/literal': '30c' },
          height: { '@expr/literal': '60r' },
          align_items: { '@expr/get_context': 'align' },
          justify_content: { '@expr/literal': 'space-between' },
          items: [{ '@block/text': 'a' }],
        },
      },
    });

    expect(snapshot.root!.props).toMatchObject({
      width: '30c',
      height: '60r',
      alignItems: 'center',
      justifyContent: 'space-between',
    });
    engine.dispose();
  });

  test('a literal or expression divider resolves to the element, and false omits it', async () => {
    const engine = await createTestEngine();
    const render = (divider: boolean | { '@expr/literal': boolean }) =>
      renderAndSettle(engine, {
        '@block/stack': { direction: 'column', divider, items: [{ '@block/text': 'a' }] },
      });

    expect((await render(true)).root!.props!.divider).toBe(true);
    expect((await render({ '@expr/literal': true })).root!.props!.divider).toBe(true);
    expect((await render(false)).root!.props).not.toHaveProperty('divider');
    engine.dispose();
  });

  test('resolves color and background_color, and omits them when unauthored', async () => {
    const engine = await createTestEngine();
    const plain = await renderAndSettle(engine, {
      '@block/stack': { direction: 'row', items: [{ '@block/text': 'a' }] },
    });
    const tinted = await renderAndSettle(engine, {
      '@block/stack': {
        direction: 'row',
        color: 'inverted',
        background_color: { '@expr/literal': 'success' },
        items: [{ '@block/text': 'a' }],
      },
    });

    expect(plain.root!.props).not.toHaveProperty('color');
    expect(plain.root!.props).not.toHaveProperty('backgroundColor');
    expect(tinted.root!.props).toMatchObject({ color: 'inverted', backgroundColor: 'success' });
    engine.dispose();
  });

  test('row block delegates to stack with row direction', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/row': {
        items: [{ '@block/text': 'a' }, { '@block/text': 'b' }],
      },
    });

    expect(snapshot.root!.type).toBe('@element/stack');
    expect(snapshot.root!.props!.direction).toBe('row');
    expect(snapshot.root!.props!.children).toHaveLength(2);
    engine.dispose();
  });
});
