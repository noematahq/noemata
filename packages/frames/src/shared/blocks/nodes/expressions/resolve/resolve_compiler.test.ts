import { BehaviorSubject, Subject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';
import { registerProbeExpression } from '../../testing/probe_expression.ts';
import { evaluateSlotBothWays } from '../../testing/evaluate_both_ways.ts';
import { ExpressionSlot } from '../../../runtime/expressions/expression_slot.ts';
import { ResolveDepthExceededError } from './resolve_errors.ts';

describe('@expr/resolve', () => {
  test('passes through a primitive unchanged', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: { '@expr/resolve': 'hello' },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
        },
      },
    });
    expect(snapshot.root?.props).toMatchObject({ text: 'hello' });
    engine.dispose();
  });

  test('passes through a static object with no expressions', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: { '@expr/resolve': { a: 'one', b: 'two' } },
        },
        block: {
          '@block/text': {
            text: { '@expr/handlebars': '{{result.a}}-{{result.b}}' },
          },
        },
      },
    });
    expect(snapshot.root?.props).toMatchObject({ text: 'one-two' });
    engine.dispose();
  });

  test('evaluates a top-level expression', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('val', new BehaviorSubject('hi'));
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: { '@expr/resolve': { '@expr/get_context': 'val' } },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
        },
      },
    });
    expect(snapshot.root?.props).toMatchObject({ text: 'hi' });
    engine.dispose();
  });

  test('evaluates expressions nested inside an object', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('name', new BehaviorSubject('Alice'));
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: {
            '@expr/resolve': {
              greeting: 'hello',
              who: { '@expr/get_context': 'name' },
            },
          },
        },
        block: {
          '@block/text': {
            text: { '@expr/handlebars': '{{result.greeting}} {{result.who}}' },
          },
        },
      },
    });
    expect(snapshot.root?.props).toMatchObject({ text: 'hello Alice' });
    engine.dispose();
  });

  test('walks arrays element-wise and evaluates expressions inside', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('tag', new BehaviorSubject('dynamic'));
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: {
            '@expr/resolve': { items: ['static', { '@expr/get_context': 'tag' }, 'tail'] },
          },
        },
        block: {
          '@block/text': {
            text: {
              '@expr/handlebars': '{{result.items.[0]}}/{{result.items.[1]}}/{{result.items.[2]}}',
            },
          },
        },
      },
    });
    expect(snapshot.root?.props).toMatchObject({ text: 'static/dynamic/tail' });
    engine.dispose();
  });

  test('evaluates expressions in deeply nested structures', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('city', new BehaviorSubject('Berlin'));
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: {
            '@expr/resolve': {
              users: [{ name: 'a', addr: { city: { '@expr/get_context': 'city' } } }],
            },
          },
        },
        block: {
          '@block/text': {
            text: { '@expr/handlebars': '{{result.users.0.addr.city}}' },
          },
        },
      },
    });
    expect(snapshot.root?.props).toMatchObject({ text: 'Berlin' });
    engine.dispose();
  });

  test('reactively updates when a nested expression changes', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('val', new BehaviorSubject('one'));

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: {
            '@expr/resolve': { nested: { value: { '@expr/get_context': 'val' } } },
          },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{result.nested.value}}' } },
        },
      },
    });

    engine.getRootContext().setBindingValue('val', 'two');
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();
    expect(snapshot.root?.props).toMatchObject({ text: 'two' });

    engine.dispose();
  });

  test('treats `@expr/*` keys as expressions even when nested in data', async () => {
    // Documents the "always evaluate, no escape" rule from the spec.
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: {
            '@expr/resolve': {
              wrapper: { '@expr/literal': 'inner' },
            },
          },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{result.wrapper}}' } },
        },
      },
    });
    expect(snapshot.root?.props).toMatchObject({ text: 'inner' });
    engine.dispose();
  });

  test('does not descend into an expression’s input subtree', async () => {
    // If `@expr/resolve` walked into the input of `@expr/literal`, it
    // would find the inner `@expr/get_context` and evaluate it (which
    // would succeed and emit "oops"). The correct behavior is to stop
    // at the expression boundary: the literal returns its input
    // verbatim, including the nested `@expr/*` key as data.
    const engine = await createTestEngine();
    engine.getRootContext().set('x', new BehaviorSubject('oops'));
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: {
            '@expr/resolve': {
              wrapped: {
                '@expr/literal': { '@expr/get_context': 'x' },
              },
            },
          },
        },
        block: {
          '@block/text': {
            text: { '@expr/handlebars': '{{result.wrapped.[@expr/get_context]}}' },
          },
        },
      },
    });
    expect(snapshot.root?.props).toMatchObject({ text: 'x' });
    engine.dispose();
  });

  /**
   * A positional path (`[0]`, `.a`) is reused by whatever moves into the
   * position, so keying each embedded expression's compile scope by path
   * would hand the survivor the removed expression's compiler state.
   * `@expr/state` makes that visible: its subject is created once per scope.
   */
  test('drops the compiler state of an expression removed from an array', async () => {
    const engine = await createTestEngine();
    const tree = (defaults: string[]) => ({
      '@block/context': {
        extend: {
          result: { '@expr/resolve': defaults.map((value) => ({ '@expr/state': value })) },
        },
        block: {
          '@block/text': {
            text: { '@expr/handlebars': '{{result.[0]}}|{{result.[1]}}' },
          },
        },
      },
    });

    expect((await renderAndSettle(engine, tree(['a', 'b']))).root?.props).toMatchObject({
      text: 'a|b',
    });
    expect((await renderAndSettle(engine, tree(['b']))).root?.props).toMatchObject({ text: 'b|' });
    engine.dispose();
  });

  test('throws ResolveDepthExceededError on excessive nesting', async () => {
    let deep: unknown = 'leaf';
    for (let i = 0; i < 100; i++) {
      deep = { next: deep };
    }

    const engine = await createTestEngine();

    try {
      await renderAndSettle(engine, {
        '@block/context': {
          extend: {
            result: { '@expr/resolve': deep },
          },
          block: {
            '@block/text': { text: { '@expr/handlebars': 'ok' } },
          },
        },
      });
    } catch {
      // Engine may surface or swallow; we inspect the snapshot below.
    }

    const snapshot = engine.buildSnapshot();
    expect(snapshot.errorCount).toBeGreaterThan(0);

    let cur: unknown = snapshot.root?.error;
    let foundDepthError = false;
    while (cur instanceof Error) {
      if (ResolveDepthExceededError.is(cur)) {
        foundDepthError = true;
        break;
      }
      cur = (cur as { cause?: unknown }).cause;
    }
    expect(foundDepthError, 'expected a ResolveDepthExceededError in the error chain').toBe(true);
    engine.dispose();
  });
});

describe('@expr/resolve instance', () => {
  test('a changed expression or literal delivers one value and keeps the others', async () => {
    const { env, registry } = await createInstanceEnv(['@expr/resolve']);
    const log = await registerProbeExpression(registry);
    const slot = new ExpressionSlot<unknown>(env);
    const kept = { '@expr/probe': 'a' };
    slot.set({ '@expr/resolve': { x: kept, y: { '@expr/probe': 'b' } } });
    const received: unknown[] = [];
    const subscription = slot.output$.subscribe((value) => received.push(value));
    const changed = { '@expr/probe': 'c' };
    slot.set({ '@expr/resolve': { x: kept, w: changed } });
    slot.set({ '@expr/resolve': { x: kept, w: changed, z: 'literal' } });

    expect({ received, ...log }).toEqual({
      received: [
        { x: 'a', y: 'b' },
        { x: 'a', w: 'c' },
        { x: 'a', w: 'c', z: 'literal' },
      ],
      created: { a: 1, b: 1, c: 1 },
      subscribed: { a: 1, b: 1, c: 1 },
    });
    subscription.unsubscribe();
    slot.dispose();
  });

  test('a changed expression whose value is pending holds the new structure until it emits', async () => {
    const { env, context } = await createInstanceEnv(['@expr/resolve', '@expr/get_context']);
    const second$ = new Subject<unknown>();
    context.set('first', new BehaviorSubject<unknown>('one'));
    context.set('second', second$);
    const slot = new ExpressionSlot<unknown>(env);
    slot.set({ '@expr/resolve': { a: { '@expr/get_context': 'first' }, b: 'kept' } });
    const received: unknown[] = [];
    const subscription = slot.output$.subscribe((value) => received.push(value));
    slot.set({ '@expr/resolve': { a: { '@expr/get_context': 'second' }, c: 'added' } });
    const pending = [...received];
    second$.next('two');

    expect({ pending, received }).toEqual({
      pending: [{ a: 'one', b: 'kept' }],
      received: [
        { a: 'one', b: 'kept' },
        { a: 'two', c: 'added' },
      ],
    });
    subscription.unsubscribe();
    slot.dispose();
  });
});

describe('@expr/resolve evaluation', () => {
  test('evaluate() gives the first value or error of the stream', async () => {
    const { env, context } = await createInstanceEnv([
      '@expr/resolve',
      '@expr/literal',
      '@expr/get_context',
      '@expr/data_table',
    ]);
    context.set('n', new BehaviorSubject<unknown>(2));
    const outcomes = await Promise.all([
      evaluateSlotBothWays(env, {
        '@expr/resolve': { a: { '@expr/get_context': 'n' }, b: [{ '@expr/literal': 'x' }] },
      }),
      evaluateSlotBothWays(env, {
        '@expr/resolve': { a: { '@expr/data_table': { '@expr/literal': Symbol('x') } } },
      }),
    ]);
    expect({ value: outcomes[0], failed: 'error' in outcomes[1] }).toEqual({
      value: { value: { a: 2, b: ['x'] } },
      failed: true,
    });
  });
});
