import { BehaviorSubject, firstValueFrom } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import type { ExprGetInput } from '@noemata/frames-schema/blocks/nodes/expressions/get/get_schema.ts';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';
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

describe('@expr/get from', () => {
  test('walks `path` from the value of `from`, or returns that value without one', async () => {
    const { env, context } = await createInstanceEnv(['@expr/get', '@expr/get_context']);
    const settings = Table.fromArrays({ key: ['db.clickhouse.cluster'], value: ['replicas'] });
    context.set('settings', new BehaviorSubject(settings));
    const first = async (input: ExprGetInput) => {
      const instance = env.create('@expr/get');
      instance.next(input);
      try {
        return await firstValueFrom(instance.output$);
      } finally {
        instance.dispose();
      }
    };
    const from = { '@expr/get_context': 'settings' };
    expect({
      cell: await first({ from, path: 'value' }),
      whole: (await first({ from })) === settings,
    }).toEqual({ cell: 'replicas', whole: true });
  });

  test('re-walks the current value when only the path changes', async () => {
    const { env, context } = await createInstanceEnv(['@expr/get', '@expr/get_context']);
    context.set('row', new BehaviorSubject({ a: 1, b: 2 }));
    const instance = env.create('@expr/get');
    const received: unknown[] = [];
    const from = { '@expr/get_context': 'row' };
    instance.next({ from, path: 'a' });
    const subscription = instance.output$.subscribe((value) => received.push(value));
    instance.next({ from, path: 'b' });
    instance.next('row.a');
    expect(received).toEqual([1, 2, 1]);
    subscription.unsubscribe();
    instance.dispose();
  });
});
