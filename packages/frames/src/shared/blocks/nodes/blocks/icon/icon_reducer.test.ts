import { describe, expect, test } from 'vitest';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

const DEFAULTS = { iconType: '', size: 'md', color: 'default' };

describe('@block/icon', () => {
  test('renders string shorthand', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, { '@block/icon': 'chevron-right' });
    expect(snapshot.root!.type).toBe('@element/icon');
    expect(snapshot.root!.props).toEqual({ ...DEFAULTS, iconType: 'chevron-right' });
    engine.dispose();
  });

  test('renders object props with literal values', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/icon': { icon_type: 'folder', size: 'lg', color: 'error' },
    });
    expect(snapshot.root!.props).toEqual({ iconType: 'folder', size: 'lg', color: 'error' });
    engine.dispose();
  });

  test('renders expression shorthand via @expr/literal', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/icon': { '@expr/literal': 'triangle-alert' },
    });
    expect(snapshot.root!.props).toEqual({ ...DEFAULTS, iconType: 'triangle-alert' });
    engine.dispose();
  });

  test('resolves size expression', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/icon': {
        icon_type: 'folder',
        size: { '@expr/literal': 'xl' },
      },
    });
    expect(snapshot.root!.props).toEqual({ ...DEFAULTS, iconType: 'folder', size: 'xl' });
    engine.dispose();
  });

  test('resolves color expression', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/icon': {
        icon_type: 'folder',
        color: { '@expr/literal': 'warning' },
      },
    });
    expect(snapshot.root!.props).toEqual({ ...DEFAULTS, iconType: 'folder', color: 'warning' });
    engine.dispose();
  });

  test('uses defaults for optional props', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/icon': { icon_type: 'folder' },
    });
    expect(snapshot.root!.props).toEqual({ ...DEFAULTS, iconType: 'folder' });
    engine.dispose();
  });
});
