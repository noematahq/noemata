import { BehaviorSubject } from 'rxjs';
import { describe, expect, test, vi } from 'vitest';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import { exprFnSchema } from '@noemata/frames-schema/blocks/nodes/expressions/_fn/_fn_schema.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

describe('@expr/_fn', () => {
  test('runs the callback on the resolved value and emits its return', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('count', new BehaviorSubject(2));
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          doubled: {
            '@expr/_fn': {
              from: { '@expr/get_context': 'count' },
              callback: (value: unknown) => (value as number) * 2,
            },
          },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{doubled}}' } },
        },
      },
    });
    expect(snapshot.root?.props).toMatchObject({ text: '4' });
    engine.dispose();
  });

  test('accepts the tuple form [from, { callback }]', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('count', new BehaviorSubject(3));
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          tripled: {
            '@expr/_fn': [
              { '@expr/get_context': 'count' },
              { callback: (value: unknown) => (value as number) * 3 },
            ],
          },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{tripled}}' } },
        },
      },
    });
    expect(snapshot.root?.props).toMatchObject({ text: '9' });
    engine.dispose();
  });

  test('re-emits when the resolved value changes', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('count', new BehaviorSubject(1));
    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          doubled: {
            '@expr/_fn': {
              from: { '@expr/get_context': 'count' },
              callback: (value: unknown) => (value as number) * 2,
            },
          },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{doubled}}' } },
        },
      },
    });

    engine.getRootContext().setBindingValue('count', 5);
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();
    expect(snapshot.root?.props).toMatchObject({ text: '10' });
    engine.dispose();
  });

  test('only invokes the callback when the value changes', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('count', new BehaviorSubject(7));
    const callback = vi.fn((value: unknown) => `n=${value}`);

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          label: {
            '@expr/_fn': {
              from: { '@expr/get_context': 'count' },
              callback,
            },
          },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{label}}' } },
        },
      },
    });
    expect(callback).toHaveBeenCalledTimes(1);

    // Same value — distinctUntilChanged skips it
    engine.getRootContext().setBindingValue('count', 7);
    await engine.waitUntilSettled();
    expect(callback).toHaveBeenCalledTimes(1);

    // New value — callback fires again
    engine.getRootContext().setBindingValue('count', 8);
    await engine.waitUntilSettled();
    expect(callback).toHaveBeenCalledTimes(2);

    engine.dispose();
  });

  test('survives swapping the inner expression type across re-renders', async () => {
    const engine = await createTestEngine();

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          out: {
            '@expr/_fn': {
              from: { '@expr/literal': 'static' },
              callback: (value: unknown) => value,
            },
          },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{out}}' } } },
      },
    });

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          out: {
            '@expr/_fn': {
              from: { '@expr/object': { key: 'k', value: 'v' } },
              callback: (value: unknown) => value,
            },
          },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{out.k}}' } } },
      },
    });
    expect(snapshot.errorCount).toBe(0);
    engine.dispose();
  });

  test.skip('schema rejects @expr/_fn without a callback', () => {
    const validator = createValidatorFromSchema(exprFnSchema, { $id: 'ExprFn' });
    const result = validator.validate({
      '@expr/_fn': { from: { '@expr/literal': 'x' } },
    });
    expect(result.valid).toBe(false);
  });

  test('works as an operator inside @expr/pipeline', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('count', new BehaviorSubject(5));

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          out: {
            '@expr/pipeline': [
              { '@expr/get_context': 'count' },
              { '@expr/_fn': { callback: (value: unknown) => (value as number) * 2 } },
            ],
          },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{out}}' } } },
      },
    });
    expect(snapshot.root?.props).toMatchObject({ text: '10' });
    engine.dispose();
  });
});
