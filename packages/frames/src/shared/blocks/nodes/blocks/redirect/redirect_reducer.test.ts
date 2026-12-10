import { describe, expect, test } from 'vitest';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

describe('@block/redirect', () => {
  test('resolves the target and the notification message', async () => {
    const engine = await createTestEngine();
    const success = await renderAndSettle(engine, {
      '@block/redirect': {
        target: { frame_id: '+/manage/connectors' },
        notify: { success: { message: { '@expr/literal': 'Created alerts.' } } },
      },
    });
    const error = await renderAndSettle(engine, {
      '@block/redirect': {
        target: { to: 'https://example.com/docs' },
        notify: { error: { message: 'Nothing to show.' } },
      },
    });
    const empty = await renderAndSettle(engine, {
      '@block/redirect': { target: { to: '' } },
    });
    expect({
      success: success.root?.props,
      error: error.root?.props,
      empty: empty.root?.props,
    }).toEqual({
      success: {
        to: { frame_id: '+/manage/connectors' },
        notify: { level: 'success', message: 'Created alerts.' },
      },
      error: {
        to: { url: 'https://example.com/docs' },
        notify: { level: 'error', message: 'Nothing to show.' },
      },
      empty: { to: null, notify: null },
    });
    engine.dispose();
  });
});
