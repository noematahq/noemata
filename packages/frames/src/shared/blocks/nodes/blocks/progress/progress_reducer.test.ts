import { describe, expect, test } from 'vitest';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

const DEFAULTS = { color: 'default', size: 'md' };

describe('@block/progress', () => {
  test('renders with fractional value (0-1 → 0-100)', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/progress': { value: 0.75 },
    });
    expect(snapshot.root!.type).toBe('@element/progress');
    expect(snapshot.root!.props).toEqual({ ...DEFAULTS, value: 75 });
    engine.dispose();
  });

  test('renders with custom color and size', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/progress': { value: 0.5, color: 'success', size: 'lg' },
    });
    expect(snapshot.root!.props).toEqual({ color: 'success', size: 'lg', value: 50 });
    engine.dispose();
  });

  test('resolves expression value', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/progress': { value: { '@expr/literal': 0.3 } },
    });
    expect(snapshot.root!.props).toEqual({ ...DEFAULTS, value: 30 });
    engine.dispose();
  });

  test('resolves color expression', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/progress': {
        value: 1,
        color: { '@expr/literal': 'error' },
      },
    });
    expect(snapshot.root!.props).toEqual({ ...DEFAULTS, value: 100, color: 'error' });
    engine.dispose();
  });

  test('renders with prepend and append labels', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/progress': { value: 0.4, prepend: '0', append: '40 / 100' },
    });
    expect(snapshot.root!.props).toEqual({
      ...DEFAULTS,
      value: 40,
      prepend: '0',
      append: '40 / 100',
    });
    engine.dispose();
  });

  test('resolves prepend expression', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/progress': { value: 0.5, prepend: { '@expr/literal': 'left' } },
    });
    expect(snapshot.root!.props).toEqual({ ...DEFAULTS, value: 50, prepend: 'left' });
    engine.dispose();
  });

  test('uses defaults for optional props', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/progress': { value: 0 },
    });
    expect(snapshot.root!.props).toEqual({ ...DEFAULTS, value: 0 });
    engine.dispose();
  });
});
