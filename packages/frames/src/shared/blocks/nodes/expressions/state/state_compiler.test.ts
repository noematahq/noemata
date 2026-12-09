import { describe, expect, test } from 'vitest';
import { BehaviorSubject, Observable, ReplaySubject } from 'rxjs';
import { BlockSuspendSignal } from '../../../runtime/engine_errors.ts';
import { SuspensionStalledError } from '../../../runtime/suspension_errors.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { createCompilerEnv } from '../../testing/create_compiler_env.ts';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';
import type { Context } from '../../../runtime/context/context.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import StateExpression from './state_compiler.ts';

describe('@expr/state', () => {
  test('creates a BehaviorSubject with string default', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          greeting: { '@expr/state': 'hello' },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{greeting}}' } },
        },
      },
    });
    expect(snapshot.root!.props).toMatchObject({ text: 'hello' });
    engine.dispose();
  });

  test('creates a BehaviorSubject with number default', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          count: { '@expr/state': 42 },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{count}}' } },
        },
      },
    });
    expect(snapshot.root!.props).toMatchObject({ text: '42' });
    engine.dispose();
  });

  test('creates a BehaviorSubject with object form default', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          theme: { '@expr/state': { defaults: 'dark' } },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{theme}}' } },
        },
      },
    });
    expect(snapshot.root!.props).toMatchObject({ text: 'dark' });
    engine.dispose();
  });

  test('updating binding value triggers re-render', async () => {
    const engine = await createTestEngine();
    const snapshot1 = await renderAndSettle(engine, {
      '@block/context': {
        id: 'root',
        extend: {
          name: { '@expr/state': 'Alice' },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': 'Hello, {{name}}!' } },
        },
      },
    });
    expect(snapshot1.root!.props).toMatchObject({ text: 'Hello, Alice!' });

    engine.getContextById('root').setBindingValue('name', 'Bob');
    await engine.waitUntilSettled();
    const snapshot2 = engine.buildSnapshot();
    expect(snapshot2.root!.props).toMatchObject({ text: 'Hello, Bob!' });

    engine.dispose();
  });

  test('multiple binding updates settle correctly', async () => {
    const engine = await createTestEngine();
    await renderAndSettle(engine, {
      '@block/context': {
        id: 'root',
        extend: {
          count: { '@expr/state': 0 },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{count}}' } },
        },
      },
    });

    engine.getContextById('root').setBindingValue('count', 1);
    engine.getContextById('root').setBindingValue('count', 2);
    engine.getContextById('root').setBindingValue('count', 3);
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();
    expect(snapshot.root!.props).toMatchObject({ text: '3' });

    engine.dispose();
  });

  test('keeps a default that matches the optional schema', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          n: { '@expr/state': { defaults: 5, schema: { type: 'number' } } },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{n}}' } } },
      },
    });
    expect(snapshot.root!.props).toMatchObject({ text: '5' });
    engine.dispose();
  });

  test('drops a default that does not match the optional schema', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          n: { '@expr/state': { defaults: 'not-a-number', schema: { type: 'number' } } },
        },
        block: { '@block/text': { text: { '@expr/handlebars': 'value={{n}}' } } },
      },
    });
    expect(snapshot.root!.props).toMatchObject({ text: 'value=' });
    engine.dispose();
  });

  test('keeps the same subject — and the written value — when the defaults expression re-emits', async () => {
    // The subject is seeded from the first resolved default and never rebuilt:
    // re-seeding would discard whatever the user has written into the binding
    // and strand consumers holding the previous subject.
    const { hooks } = await createCompilerEnv([
      '@expr/state',
      '@expr/get_context',
      '@expr/literal',
    ]);
    const seed = new BehaviorSubject<unknown>('first');
    (hooks.context as Context).set('seedKey', seed);

    const input = { '@expr/state': { defaults: { '@expr/get_context': 'seedKey' } } };
    const compileOnce = (): BehaviorSubject<unknown> => {
      let compiled!: BehaviorSubject<unknown>;
      hooks.cycle(() => {
        compiled = useCompiler()(input, hooks.context) as BehaviorSubject<unknown>;
      });
      return compiled;
    };

    const first = compileOnce();
    expect(first.value).toBe('first');

    first.next('user-edited');
    seed.next('second');
    const second = compileOnce();

    expect(second).toBe(first);
    expect(second.value).toBe('user-edited');

    hooks.dispose();
  });
});

/** What `run` throws, or `null` when it returns. */
function thrownBy(run: () => void): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return null;
}

describe('@expr/state instance', () => {
  test('keeps its subject and value across inputs with the same definition', async () => {
    const { env } = await createInstanceEnv([]);
    const instance = new StateExpression(env);
    instance.next({ defaults: 'first', schema: { type: 'string' } });
    const subject = instance.output$;
    const seeded = subject.value;
    subject.next('written');
    instance.next({ defaults: 'first', schema: { type: 'string' } });
    const kept = subject.value;
    instance.next({ defaults: 'first', schema: { type: 'string', minLength: 1 } });
    const schemaChanged = subject.value;
    subject.next('written');
    instance.next({ defaults: 'second', schema: { type: 'string', minLength: 1 } });

    expect({
      seeded,
      kept,
      schemaChanged,
      defaultsChanged: subject.value,
      same: instance.output$ === subject,
    }).toEqual({
      seeded: 'first',
      kept: 'written',
      schemaChanged: 'first',
      defaultsChanged: 'second',
      same: true,
    });
    instance.dispose();
  });

  test('seeds a changed asynchronous default once it emits', async () => {
    const { env, context } = await createInstanceEnv(['@expr/get_context']);
    const seed = new ReplaySubject<unknown>(1);
    context.set('seed', seed);
    const instance = new StateExpression(env);
    instance.next('first');
    instance.output$.next('written');
    const input = { defaults: { '@expr/get_context': 'seed' } };

    const signal = thrownBy(() => instance.next(input));
    const pending = instance.output$.value;
    seed.next('late');
    await (signal as BlockSuspendSignal).promise;
    instance.next(input);

    expect({ pending, value: instance.output$.value }).toEqual({
      pending: 'written',
      value: 'late',
    });
    instance.dispose();
  });

  test('suspends until an asynchronous default emits, then seeds from it', async () => {
    const { env, context } = await createInstanceEnv(['@expr/get_context']);
    const seed = new ReplaySubject<unknown>(1);
    context.set('seed', seed);
    const instance = new StateExpression(env);
    const input = { defaults: { '@expr/get_context': 'seed' } };

    const signal = thrownBy(() => instance.next(input));
    expect(BlockSuspendSignal.is(signal) && signal.promise !== null).toBe(true);

    seed.next('late');
    await (signal as BlockSuspendSignal).promise;
    instance.next(input);

    expect(instance.output$.value).toBe('late');
    instance.dispose();
  });
  test.each(['promise', 'retry$'] as const)(
    'a loading @expr/state fails once its default replays a settled suspension (%s)',
    async (waitsOn) => {
      const { env } = await createInstanceEnv(['@expr/raw']);
      const settled =
        waitsOn === 'promise'
          ? new BlockSuspendSignal(Promise.resolve())
          : new BlockSuspendSignal(null, new BehaviorSubject(1));
      let subscriptions = 0;
      const default$ = new Observable<string>((subscriber) => {
        // Ends a retry loop, so a regression fails instead of hanging.
        if (++subscriptions > 10) {
          subscriber.next('looped');
          return;
        }
        subscriber.error(settled);
      });
      const instance = env.create('@expr/state');
      instance.next({ defaults: { '@expr/raw': default$ } });
      for (let turn = 0; turn < 5; turn++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      let failure: unknown = null;
      instance.output$.subscribe({ error: (error: unknown) => (failure = error) }).unsubscribe();

      expect({ stalled: SuspensionStalledError.is(failure), subscriptions }).toEqual({
        stalled: true,
        subscriptions: 2,
      });
      instance.dispose();
    },
  );
});
