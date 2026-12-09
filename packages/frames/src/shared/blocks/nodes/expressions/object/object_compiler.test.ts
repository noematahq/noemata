import { BehaviorSubject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';
import { registerProbeExpression } from '../../testing/probe_expression.ts';

describe('@expr/object', () => {
  test('constructs an object from static key and value', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: { '@expr/object': { key: 'name', value: 'Alice' } },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{result.name}}' } },
        },
      },
    });
    expect(snapshot.root?.props).toMatchObject({ text: 'Alice' });
    engine.dispose();
  });

  test('constructs an object from expression value', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('greeting', new BehaviorSubject('Hello'));
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: { '@expr/object': { key: 'msg', value: { '@expr/get_context': 'greeting' } } },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{result.msg}}' } },
        },
      },
    });
    expect(snapshot.root?.props).toMatchObject({ text: 'Hello' });
    engine.dispose();
  });

  test('constructs an object from expression key', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('fieldName', new BehaviorSubject('color'));
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: {
            '@expr/object': { key: { '@expr/get_context': 'fieldName' }, value: 'red' },
          },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{result.color}}' } },
        },
      },
    });
    expect(snapshot.root?.props).toMatchObject({ text: 'red' });
    engine.dispose();
  });

  test('reactively updates when context value changes', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('val', new BehaviorSubject('first'));

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: { '@expr/object': { key: 'data', value: { '@expr/get_context': 'val' } } },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{result.data}}' } },
        },
      },
    });

    engine.getRootContext().setBindingValue('val', 'second');
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();
    expect(snapshot.root?.props).toMatchObject({ text: 'second' });

    engine.dispose();
  });
});

describe('@expr/object input forms', () => {
  /** Render `expression` into a context binding and read `path` back out. */
  async function resolve(expression: unknown, path: string) {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: { result: expression },
        block: { '@block/text': { text: { '@expr/handlebars': `{{${path}}}` } } },
      },
    } as never);
    engine.dispose();
    return (snapshot.root?.props as { text?: string }).text;
  }

  // Several pairs is a merge, which is `@expr/spread`'s job — including which
  // one wins on a duplicate key.
  test('several keys come from spreading single pairs', async () => {
    const input = {
      '@expr/spread': [
        { '@expr/object': { key: 'a', value: 'first' } },
        { '@expr/object': { key: 'b', value: 'second' } },
      ],
    };
    expect(await resolve(input, 'result.a')).toBe('first');
    expect(await resolve(input, 'result.b')).toBe('second');
  });
});

describe('@expr/spread', () => {
  async function resolve(expression: unknown, path: string) {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: { result: expression },
        block: { '@block/text': { text: { '@expr/handlebars': `{{${path}}}` } } },
      },
    } as never);
    engine.dispose();
    return (snapshot.root?.props as { text?: string }).text;
  }

  test('merges literal objects left to right', async () => {
    const input = { '@expr/spread': [{ a: '1', b: '2' }, { b: '3' }] };
    expect(await resolve(input, 'result.a')).toBe('1');
    expect(await resolve(input, 'result.b')).toBe('3');
  });

  test('merges an expression part', async () => {
    const input = {
      '@expr/spread': [{ base: 'kept' }, { '@expr/object': { key: 'added', value: 'yes' } }],
    };
    expect(await resolve(input, 'result.base')).toBe('kept');
    expect(await resolve(input, 'result.added')).toBe('yes');
  });

  test('an empty spread is an empty object', async () => {
    expect(await resolve({ '@expr/spread': [] }, 'result.anything')).toBe('');
  });
});

describe('@expr/object instance', () => {
  test('a changed value does not re-create or re-subscribe the key', async () => {
    const { env, registry } = await createInstanceEnv(['@expr/object']);
    const log = await registerProbeExpression(registry);
    const instance = env.create('@expr/object');
    const key = { '@expr/probe': 'name' };
    instance.next({ key, value: 'Alice' });
    const received: unknown[] = [];
    const subscription = instance.output$.subscribe((value) => received.push(value));
    instance.next({ key, value: 'Bob' });

    expect({ received, ...log }).toEqual({
      received: [{ name: 'Alice' }, { name: 'Bob' }],
      created: { name: 1 },
      subscribed: { name: 1 },
    });
    subscription.unsubscribe();
    instance.dispose();
  });
});
