import { describe, expect, test } from 'vitest';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

describe('@expr/get_context', () => {
  test('reads a context value by key', async () => {
    const engine = await createTestEngine();

    // Parent context declares `greeting`, child context reads it via @expr/get_context
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          greeting: { '@expr/literal': 'Hello, world!' },
        },
        block: {
          '@block/context': {
            extend: {
              resolved: { '@expr/get_context': 'greeting' },
            },
            block: {
              '@block/text': { text: { '@expr/handlebars': '{{resolved}}' } },
            },
          },
        },
      },
    });

    expect(snapshot.root?.props).toMatchObject({ text: 'Hello, world!' });

    engine.dispose();
  });

  test('reads a binding value', async () => {
    const engine = await createTestEngine();

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          counter: { '@expr/state': 42 },
        },
        block: {
          '@block/context': {
            extend: {
              value: { '@expr/get_context': 'counter' },
            },
            block: {
              '@block/text': { text: { '@expr/handlebars': '{{value}}' } },
            },
          },
        },
      },
    });

    expect(snapshot.root?.props).toMatchObject({ text: '42' });

    engine.dispose();
  });

  test('reactively updates when context value changes', async () => {
    const engine = await createTestEngine();

    await renderAndSettle(engine, {
      '@block/context': {
        id: 'outer',
        extend: {
          name: { '@expr/state': 'Alice' },
        },
        block: {
          '@block/context': {
            extend: {
              resolved: { '@expr/get_context': 'name' },
            },
            block: {
              '@block/text': { text: { '@expr/handlebars': '{{resolved}}' } },
            },
          },
        },
      },
    });

    // Change the parent binding
    engine.getContextById('outer').setBindingValue('name', 'Bob');
    await engine.waitUntilSettled();

    const snapshot = engine.buildSnapshot();
    expect(snapshot.root?.props).toMatchObject({ text: 'Bob' });

    engine.dispose();
  });
});
