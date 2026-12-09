import { describe, expect, test } from 'vitest';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';

const DEFAULTS = { text: '', size: 'sm', color: 'default' };

describe('@block/text', () => {
  test('renders string shorthand', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, { '@block/text': 'Hello, world!' });
    expect(snapshot.root!.type).toBe('@element/text');
    expect(snapshot.root!.props).toEqual({ width: 'auto', ...DEFAULTS, text: 'Hello, world!' });
    engine.dispose();
  });

  test('renders object props with literal values', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/text': { text: 'Title', size: 'xl', color: 'error' },
    });
    expect(snapshot.root!.props).toEqual({
      width: 'auto',
      text: 'Title',
      size: 'xl',
      color: 'error',
    });
    engine.dispose();
  });

  test('renders a description as an info tooltip after the text', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/text': { text: 'p95', size: 'xs', description: 'Run duration percentile' },
    });
    const { description } = snapshot.root!.props!.children as { description: SnapshotNode };
    expect({ type: description.type, props: description.props }).toEqual({
      type: '@element/tooltip',
      props: { content: 'Run duration percentile', size: 'xs' },
    });
    engine.dispose();
  });

  test('passes an authored width to the element', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/text': { text: 'Title', width: 'fill' },
    });
    expect(snapshot.root!.props).toEqual({
      ...DEFAULTS,
      text: 'Title',
      width: 'fill',
    });
    engine.dispose();
  });

  test('renders expression shorthand via @expr/literal', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/text': { '@expr/literal': 'Compiled text' },
    });
    expect(snapshot.root!.props).toEqual({ width: 'auto', ...DEFAULTS, text: 'Compiled text' });
    engine.dispose();
  });

  test('renders with @expr/state from context', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          greeting: { '@expr/state': 'hello' },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{greeting}}' } },
        },
      },
    });

    expect(snapshot.root?.props).toMatchObject({
      text: 'hello',
    });
    engine.dispose();
  });

  test('renders number shorthand', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, { '@block/text': 42 });
    expect(snapshot.root!.props).toEqual({ width: 'auto', ...DEFAULTS, text: '42' });
    engine.dispose();
  });

  test('renders a numeric text prop', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, { '@block/text': { text: 1500 } });
    expect(snapshot.root!.props).toEqual({ width: 'auto', ...DEFAULTS, text: '1500' });
    engine.dispose();
  });

  test('formats a numeric value via format', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/text': { text: 1500, format: 'bytes' },
    });
    expect(snapshot.root!.props).toEqual({ width: 'auto', ...DEFAULTS, text: '1.5 KB' });
    engine.dispose();
  });

  test('takes format from an expression, so presentation can be conditional', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: { unit: { '@expr/literal': 'bytes' } },
        block: {
          '@block/text': {
            text: 1500,
            format: {
              '@expr/case': {
                lookup: {
                  from: { '@expr/get': 'unit' },
                  cases: { bytes: 'bytes', ms: 'duration' },
                },
              },
            },
          },
        },
      },
    } as never);
    expect(snapshot.root!.props).toEqual({ width: 'auto', ...DEFAULTS, text: '1.5 KB' });
    engine.dispose();
  });

  test('leaves string values untouched when format is set', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/text': { text: 'n/a', format: 'bytes' },
    });
    expect(snapshot.root!.props).toEqual({ width: 'auto', ...DEFAULTS, text: 'n/a' });
    engine.dispose();
  });

  test('uses defaults for optional props', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, { '@block/text': { text: 'Just text' } });
    expect(snapshot.root!.props).toEqual({ width: 'auto', ...DEFAULTS, text: 'Just text' });
    engine.dispose();
  });

  describe('spans', () => {
    test('resolves shorthand and structured spans in order', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderAndSettle(engine, {
        '@block/text': {
          color: 'muted',
          text: [
            { text: '$0.25', weight: 'bold', color: 'default' },
            ' / day · ',
            { text: 75, weight: 'semibold', color: 'error' },
            42,
          ],
        },
      });
      expect(snapshot.root!.props).toEqual({
        width: 'auto',
        size: 'sm',
        color: 'muted',
        text: [
          { text: '$0.25', weight: 'bold', color: 'default' },
          { text: ' / day · ', color: 'muted' },
          { text: '75', weight: 'semibold', color: 'error' },
          { text: '42', color: 'muted' },
        ],
      });
      engine.dispose();
    });

    test('applies the block format to numeric spans unless a span sets its own', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderAndSettle(engine, {
        '@block/text': {
          format: 'bytes',
          weight: 'medium',
          text: [{ text: 1500 }, ' of ', { text: 0.75, format: 'percent' }, { text: 'n/a' }],
        },
      });
      expect(snapshot.root!.props).toEqual({
        width: 'auto',
        size: 'sm',
        color: 'default',
        weight: 'medium',
        text: [
          { text: '1.5 KB', weight: 'medium' },
          { text: ' of ', weight: 'medium' },
          { text: '75%', weight: 'medium' },
          { text: 'n/a', weight: 'medium' },
        ],
      });
      engine.dispose();
    });

    test('resolves expression-valued span props from context', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderAndSettle(engine, {
        '@block/context': {
          extend: {
            runs: { '@expr/literal': 1694 },
            tone: { '@expr/literal': 'warning' },
          },
          block: {
            '@block/text': {
              text: [
                { text: { '@expr/handlebars': '{{runs}}' }, weight: 'bold' },
                ' runs / hour · ',
                { text: { '@expr/get': 'runs' }, color: { '@expr/get': 'tone' } },
              ],
            },
          },
        },
      } as never);
      expect(snapshot.root!.props).toEqual({
        width: 'auto',
        size: 'sm',
        color: 'default',
        text: [
          { text: '1694', weight: 'bold' },
          { text: ' runs / hour · ' },
          { text: '1694', color: 'warning' },
        ],
      });
      engine.dispose();
    });

    test('keeps markup in interpolated values as span text', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderAndSettle(engine, {
        '@block/context': {
          extend: { name: { '@expr/literal': '<strong>checkout</strong>' } },
          block: {
            '@block/text': { text: [{ text: { '@expr/get': 'name' }, weight: 'bold' }] },
          },
        },
      } as never);
      expect(snapshot.root!.props).toMatchObject({
        text: [{ text: '<strong>checkout</strong>', weight: 'bold' }],
      });
      engine.dispose();
    });
  });
});
