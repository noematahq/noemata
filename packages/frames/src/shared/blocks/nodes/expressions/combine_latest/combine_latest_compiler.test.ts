import { BehaviorSubject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

describe('@expr/combine_latest', () => {
  test('emits an array of resolved values from multiple expressions', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('a', new BehaviorSubject('one'));
    engine.getRootContext().set('b', new BehaviorSubject('two'));
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          values: {
            '@expr/combine_latest': [{ '@expr/get_context': 'a' }, { '@expr/get_context': 'b' }],
          },
        },
        block: {
          '@block/text': {
            text: { '@expr/handlebars': '{{values.[0]}}/{{values.[1]}}' },
          },
        },
      },
    });
    expect(snapshot.root?.props).toMatchObject({ text: 'one/two' });
    engine.dispose();
  });

  test('re-emits when any input expression changes', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('a', new BehaviorSubject('one'));
    engine.getRootContext().set('b', new BehaviorSubject('two'));
    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          values: {
            '@expr/combine_latest': [{ '@expr/get_context': 'a' }, { '@expr/get_context': 'b' }],
          },
        },
        block: {
          '@block/text': {
            text: { '@expr/handlebars': '{{values.[0]}}/{{values.[1]}}' },
          },
        },
      },
    });

    engine.getRootContext().setBindingValue('b', 'CHANGED');
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();
    expect(snapshot.root?.props).toMatchObject({ text: 'one/CHANGED' });
    engine.dispose();
  });

  test('handles a single-expression input', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('only', new BehaviorSubject('hello'));
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          values: {
            '@expr/combine_latest': [{ '@expr/get_context': 'only' }],
          },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{values.[0]}}' } },
        },
      },
    });
    expect(snapshot.root?.props).toMatchObject({ text: 'hello' });
    engine.dispose();
  });

  test('handles an empty array', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          values: { '@expr/combine_latest': [] },
        },
        block: {
          '@block/text': {
            text: { '@expr/handlebars': '[{{values.[0]}}{{values.[1]}}]' },
          },
        },
      },
    });
    expect(snapshot.errorCount).toBe(0);
    expect(snapshot.root?.props).toMatchObject({ text: '[]' });
    engine.dispose();
  });

  test('survives shrinking the input array from non-empty to empty across re-renders', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('a', new BehaviorSubject('one'));

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          values: { '@expr/combine_latest': [{ '@expr/get_context': 'a' }] },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{values.[0]}}' } } },
      },
    });

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: { values: { '@expr/combine_latest': [] } },
        block: { '@block/text': { text: { '@expr/handlebars': 'static' } } },
      },
    });
    expect(snapshot.errorCount).toBe(0);
    engine.dispose();
  });

  test('survives swapping the inner expression type at a positional index across re-renders', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('a', new BehaviorSubject('one'));

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          values: { '@expr/combine_latest': [{ '@expr/literal': 'static' }] },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{values.[0]}}' } } },
      },
    });

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          values: {
            '@expr/combine_latest': [{ '@expr/object': { key: 'k', value: 'v' } }],
          },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{values.[0].k}}' } } },
      },
    });
    expect(snapshot.errorCount).toBe(0);
    engine.dispose();
  });
});
