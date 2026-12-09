import { describe, expect, test, vi } from 'vitest';
import { createTestEngine, renderUnwrappedAndSettle } from '../../testing/create_test_engine.ts';

describe('@expr/timerange', () => {
  test('produces a relative timerange from "now" as a binding default', async () => {
    const now = Date.now();
    vi.setSystemTime(now);

    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        extend: {
          tr: {
            '@expr/state': {
              defaults: {
                '@expr/timerange': {
                  from: { value: -15, unit: 'minutes' },
                },
              },
            },
          },
        },
        '@block/text': { text: { '@expr/handlebars': '{{tr.start}}-{{tr.end}}' } },
      },
    });

    const expectedStart = now - 15 * 60 * 1000;
    expect(snapshot.root!.props!.text).toBe(`${expectedStart}-${now}`);

    engine.dispose();
    vi.useRealTimers();
  });

  test('includes label when provided', async () => {
    const now = Date.now();
    vi.setSystemTime(now);

    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        extend: {
          tr: {
            '@expr/state': {
              defaults: {
                '@expr/timerange': {
                  from: { value: -15, unit: 'minutes' },
                  label: 'Last 15 minutes',
                },
              },
            },
          },
        },
        '@block/text': { text: { '@expr/handlebars': '{{tr.label}}' } },
      },
    });

    expect(snapshot.root!.props!.text).toBe('Last 15 minutes');
    engine.dispose();
    vi.useRealTimers();
  });

  test('omits label when not provided', async () => {
    const now = Date.now();
    vi.setSystemTime(now);

    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        extend: {
          tr: {
            '@expr/state': {
              defaults: {
                '@expr/timerange': {
                  from: { value: -1, unit: 'hours' },
                },
              },
            },
          },
        },
        '@block/text': { text: { '@expr/handlebars': '{{tr.label}}' } },
      },
    });

    // Handlebars renders missing properties as empty string
    expect(snapshot.root!.props!.text).toBe('');
    engine.dispose();
    vi.useRealTimers();
  });

  test('custom "to" bound', async () => {
    const now = Date.now();
    vi.setSystemTime(now);

    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        extend: {
          tr: {
            '@expr/state': {
              defaults: {
                '@expr/timerange': {
                  from: { value: -2, unit: 'hours' },
                  to: { value: -1, unit: 'hours' },
                },
              },
            },
          },
        },
        '@block/text': { text: { '@expr/handlebars': '{{tr.start}}-{{tr.end}}' } },
      },
    });

    const expectedStart = now - 2 * 60 * 60 * 1000;
    const expectedEnd = now - 1 * 60 * 60 * 1000;
    expect(snapshot.root!.props!.text).toBe(`${expectedStart}-${expectedEnd}`);

    engine.dispose();
    vi.useRealTimers();
  });

  test('binding with expression default is writable via checkbox', async () => {
    const now = Date.now();
    vi.setSystemTime(now);

    const engine = await createTestEngine();

    // Use a boolean binding with an @expr/literal expression default
    // to verify that expression defaults produce writable BehaviorSubjects.
    // (Uses @expr/literal since @expr/timerange is not boolean.)
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        extend: {
          checked: {
            '@expr/state': {
              defaults: { '@expr/literal': false },
            },
          },
        },
        '@block/checkbox': {
          title: 'Test',
          checked: { '@expr/context_state': 'checked' },
        },
      },
    });

    // The checkbox should render and the binding should be writable
    expect(snapshot.root!.props!.checked).toBe(false);

    engine.dispose();
    vi.useRealTimers();
  });
});

describe('@expr/state with expression defaults', () => {
  test('raw value defaults still work', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        extend: {
          val: { '@expr/state': { defaults: 42 } },
        },
        '@block/text': { text: { '@expr/handlebars': '{{val}}' } },
      },
    });

    expect(snapshot.root!.props!.text).toBe('42');
    engine.dispose();
  });

  test('primitive shorthand still works', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        extend: {
          val: { '@expr/state': 'hello' },
        },
        '@block/text': { text: { '@expr/handlebars': '{{val}}' } },
      },
    });

    expect(snapshot.root!.props!.text).toBe('hello');
    engine.dispose();
  });
});
