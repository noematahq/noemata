import { describe, expect, test } from 'vitest';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

describe('@block/column', () => {
  test('delegates to @block/stack with direction column (array shorthand)', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/column': [{ '@block/text': 'A' }, { '@block/text': 'B' }],
    });
    expect(snapshot.root!.type).toBe('@element/stack');
    expect(snapshot.root!.props).toMatchObject({ direction: 'column' });
    engine.dispose();
  });

  test('delegates with gap prop', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/column': {
        gap: 'lg',
        items: [{ '@block/text': 'A' }],
      },
    });
    expect(snapshot.root!.props).toMatchObject({ direction: 'column', gap: 'lg' });
    engine.dispose();
  });

  test('forwards box and layout options to the stack', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/column': {
        gap: 'sm',
        padding: 'lg',
        width: 'fill',
        height: '24r',
        align_items: 'center',
        justify_content: 'space-between',
        divider: true,
        color: 'muted',
        background_color: 'info',
        items: [{ '@block/text': 'A' }],
      },
    });
    expect(snapshot.root!.type).toBe('@element/stack');
    expect(snapshot.root!.props).toMatchObject({
      direction: 'column',
      gap: 'sm',
      padding: 'lg',
      width: 'fill',
      height: '24r',
      alignItems: 'center',
      justifyContent: 'space-between',
      divider: true,
      color: 'muted',
      backgroundColor: 'info',
    });
    engine.dispose();
  });
});
