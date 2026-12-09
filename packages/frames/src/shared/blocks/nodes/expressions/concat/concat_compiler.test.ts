import { BehaviorSubject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

describe('@expr/concat', () => {
  test('concatenates two array-valued expressions', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('left', new BehaviorSubject(['a', 'b']));
    engine.getRootContext().set('right', new BehaviorSubject(['c', 'd']));
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          items: {
            '@expr/concat': [{ '@expr/get_context': 'left' }, { '@expr/get_context': 'right' }],
          },
        },
        block: {
          '@block/text': {
            text: {
              '@expr/handlebars': '{{items.[0]}}{{items.[1]}}{{items.[2]}}{{items.[3]}}',
            },
          },
        },
      },
    });
    expect(snapshot.root?.props).toMatchObject({ text: 'abcd' });
    engine.dispose();
  });

  test('concatenates three array-valued expressions', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('a', new BehaviorSubject([1]));
    engine.getRootContext().set('b', new BehaviorSubject([2, 3]));
    engine.getRootContext().set('c', new BehaviorSubject([4]));
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          items: {
            '@expr/concat': [
              { '@expr/get_context': 'a' },
              { '@expr/get_context': 'b' },
              { '@expr/get_context': 'c' },
            ],
          },
        },
        block: {
          '@block/text': {
            text: {
              '@expr/handlebars': '{{items.[0]}},{{items.[1]}},{{items.[2]}},{{items.[3]}}',
            },
          },
        },
      },
    });
    expect(snapshot.root?.props).toMatchObject({ text: '1,2,3,4' });
    engine.dispose();
  });

  test('re-emits when any source array changes', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('left', new BehaviorSubject(['x']));
    engine.getRootContext().set('right', new BehaviorSubject(['y']));
    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          items: {
            '@expr/concat': [{ '@expr/get_context': 'left' }, { '@expr/get_context': 'right' }],
          },
        },
        block: {
          '@block/text': {
            text: { '@expr/handlebars': '{{items.[0]}}{{items.[1]}}' },
          },
        },
      },
    });

    engine.getRootContext().setBindingValue('right', ['Z']);
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();
    expect(snapshot.root?.props).toMatchObject({ text: 'xZ' });
    engine.dispose();
  });

  test.skip('errors when an inner expression resolves to a non-array', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('left', new BehaviorSubject<unknown>('not-an-array'));
    engine.getRootContext().set('right', new BehaviorSubject<unknown[]>(['c']));

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          items: {
            '@expr/concat': [{ '@expr/get_context': 'left' }, { '@expr/get_context': 'right' }],
          },
        },
        block: {
          '@block/text': {
            text: { '@expr/handlebars': '{{items.[0]}}|{{items.[1]}}' },
          },
        },
      },
    });
    expect(snapshot.errorCount).toBeGreaterThan(0);
    engine.dispose();
  });
});
