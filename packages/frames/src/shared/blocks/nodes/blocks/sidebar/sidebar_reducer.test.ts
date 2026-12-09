import { describe, expect, test } from 'vitest';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

describe('@block/sidebar', () => {
  test('starts collapsed by default but keeps its body mounted', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/sidebar': {
        title: 'Navigation',
        '@block/text': 'Body content',
      },
    });

    expect(snapshot.root!.type).toBe('@element/sidebar');
    expect(snapshot.root!.props!.title).toBe('Navigation');
    // Omitted `open` defaults to a writable in-memory state seeded `false`.
    expect(snapshot.root!.props!.open).toBe(false);
    expect(typeof snapshot.root!.props!.setOpen).toBe('function');
    // The body is reduced even while collapsed, so its state survives a toggle;
    // the component hides it with CSS rather than unmounting.
    expect((snapshot.root!.props!.children as { type: string }).type).toBe('@element/text');
    engine.dispose();
  });

  test('opens when the open binding is seeded true', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/sidebar': {
        title: 'Navigation',
        open: { '@expr/state': { defaults: true } },
        '@block/text': 'Body content',
      },
    });

    expect(snapshot.root!.props!.open).toBe(true);
    expect(typeof snapshot.root!.props!.setOpen).toBe('function');
    engine.dispose();
  });

  test('drops the setter for a read-only open binding', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/sidebar': {
        open: true,
        '@block/text': 'Body content',
      },
    });

    // A literal resolves read-only, so there is no writable toggle.
    expect(snapshot.root!.props!.open).toBe(true);
    expect(snapshot.root!.props!.setOpen).toBeUndefined();
    engine.dispose();
  });

  test('defaults the collapsed icon and padding', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/sidebar': {
        '@block/text': 'Body content',
      },
    });

    expect(snapshot.root!.props!.icon).toBe('square-arrow-right');
    expect(snapshot.root!.props!.padding).toBe('md');
    expect(snapshot.root!.props!.title).toBeUndefined();
    engine.dispose();
  });

  test('forwards a custom icon and box style props', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/sidebar': {
        icon: 'menu',
        width: '80c',
        height: 'fill',
        padding: 'lg',
        block: { '@block/text': 'Body content' },
      },
    });

    expect(snapshot.root!.props!.icon).toBe('menu');
    expect(snapshot.root!.props!.width).toBe('80c');
    expect(snapshot.root!.props!.height).toBe('fill');
    expect(snapshot.root!.props!.padding).toBe('lg');
    expect((snapshot.root!.props!.children as { type: string }).type).toBe('@element/text');
    engine.dispose();
  });
});
