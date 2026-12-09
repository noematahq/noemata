import { describe, expect, test } from 'vitest';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

const DEFAULTS = { title: '', color: 'default', variant: 'default' };

describe('@block/badge', () => {
  test('renders string shorthand', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, { '@block/badge': 'Status OK' });
    expect(snapshot.root!.type).toBe('@element/badge');
    expect(snapshot.root!.props).toEqual({ ...DEFAULTS, title: 'Status OK' });
    engine.dispose();
  });

  test('renders object props with literal values', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/badge': { title: 'Error', color: 'error' },
    });
    expect(snapshot.root!.props).toEqual({ ...DEFAULTS, title: 'Error', color: 'error' });
    engine.dispose();
  });

  test('renders expression shorthand via @expr/literal', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/badge': { '@expr/literal': 'Compiled badge' },
    });
    expect(snapshot.root!.props).toEqual({ ...DEFAULTS, title: 'Compiled badge' });
    engine.dispose();
  });

  test('resolves color expression', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/badge': {
        title: 'Warning',
        color: { '@expr/literal': 'warning' },
      },
    });
    expect(snapshot.root!.props).toEqual({ ...DEFAULTS, title: 'Warning', color: 'warning' });
    engine.dispose();
  });

  test('resolves variant literal', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/badge': { title: 'Live', color: 'success', variant: 'status' },
    });
    expect(snapshot.root!.props).toEqual({
      ...DEFAULTS,
      title: 'Live',
      color: 'success',
      variant: 'status',
    });
    engine.dispose();
  });

  test('resolves variant expression', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/badge': {
        title: 'Draft',
        variant: { '@expr/literal': 'outline' },
      },
    });
    expect(snapshot.root!.props).toEqual({ ...DEFAULTS, title: 'Draft', variant: 'outline' });
    engine.dispose();
  });

  test('resolves icon as a literal and as an expression', async () => {
    const engine = await createTestEngine();
    const literal = await renderAndSettle(engine, {
      '@block/badge': { title: 'Firing', color: 'error', icon: 'bell' },
    });
    const expression = await renderAndSettle(engine, {
      '@block/badge': { title: 'Firing', icon: { '@expr/literal': 'bell-ring' } },
    });
    expect(literal.root!.props).toEqual({
      ...DEFAULTS,
      title: 'Firing',
      color: 'error',
      iconType: 'bell',
    });
    expect(expression.root!.props).toEqual({ ...DEFAULTS, title: 'Firing', iconType: 'bell-ring' });
    engine.dispose();
  });

  test('uses defaults for optional props', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/badge': { title: 'Just title' },
    });
    expect(snapshot.root!.props).toEqual({ ...DEFAULTS, title: 'Just title' });
    engine.dispose();
  });
});
