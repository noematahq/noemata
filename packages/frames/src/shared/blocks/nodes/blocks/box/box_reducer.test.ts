import { describe, expect, test } from 'vitest';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

describe('@block/box', () => {
  test('renders a child with auto sizing by default (no width/height)', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/box': { '@block/text': 'inside box' },
    });
    expect(snapshot.root!.type).toBe('@element/box');
    expect(snapshot.root!.props).not.toHaveProperty('width');
    expect(snapshot.root!.props).not.toHaveProperty('height');
    engine.dispose();
  });

  test('renders with explicit block property', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/box': {
        height: 'fill',
        block: { '@block/text': 'via block prop' },
      },
    });
    expect(snapshot.root!.type).toBe('@element/box');
    expect(snapshot.root!.props).toMatchObject({ height: 'fill' });
    engine.dispose();
  });

  test('defaults padding to none', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/box': { '@block/text': 'inside box' },
    });
    expect(snapshot.root!.props).toMatchObject({ padding: 'none' });
    engine.dispose();
  });

  test('renders with an explicit padding token', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/box': { padding: 'md', '@block/text': 'padded' },
    });
    expect(snapshot.root!.props).toMatchObject({ padding: 'md' });
    engine.dispose();
  });

  test('forwards fixed (number) and percentage dimensions', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/box': { width: '75c', height: '12r', '@block/text': 'sized' },
    });
    expect(snapshot.root!.props).toMatchObject({ width: '75c', height: '12r' });
    engine.dispose();
  });

  test('forwards the fill dimension', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/box': { height: 'fill', '@block/text': 'filling' },
    });
    expect(snapshot.root!.props).toMatchObject({ height: 'fill' });
    engine.dispose();
  });
});

describe('@block/box colors', () => {
  test('omits color and backgroundColor when unauthored', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/box': { '@block/text': 'plain' },
    });
    expect(snapshot.root!.props).not.toHaveProperty('color');
    expect(snapshot.root!.props).not.toHaveProperty('backgroundColor');
    engine.dispose();
  });

  test('forwards literal color and background_color', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/box': { color: 'muted', background_color: 'warning', '@block/text': 'tinted' },
    });
    expect(snapshot.root!.props).toMatchObject({ color: 'muted', backgroundColor: 'warning' });
    engine.dispose();
  });

  test('resolves an expression background_color', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/box': {
        background_color: { '@expr/literal': 'error' },
        '@block/text': 'tinted',
      },
    });
    expect(snapshot.root!.props).toMatchObject({ backgroundColor: 'error' });
    engine.dispose();
  });

  test('forwards border only when it resolves true', async () => {
    const engine = await createTestEngine();
    const bordered = await renderAndSettle(engine, {
      '@block/box': {
        background_color: 'info',
        border: { '@expr/literal': true },
        '@block/text': 'x',
      },
    });
    expect(bordered.root!.props).toMatchObject({ border: true });
    const plain = await renderAndSettle(engine, {
      '@block/box': { background_color: 'info', border: false, '@block/text': 'x' },
    });
    expect(plain.root!.props).not.toHaveProperty('border');
    engine.dispose();
  });

  test('forwards overflow only when authored', async () => {
    const engine = await createTestEngine();
    const scrolling = await renderAndSettle(engine, {
      '@block/box': { height: '12r', overflow: 'scroll', '@block/text': 'x' },
    });
    expect(scrolling.root!.props).toMatchObject({ height: '12r', overflow: 'scroll' });
    const plain = await renderAndSettle(engine, {
      '@block/box': { height: '12r', '@block/text': 'x' },
    });
    expect(plain.root!.props).not.toHaveProperty('overflow');
    engine.dispose();
  });
});
