import { BehaviorSubject, firstValueFrom, Observable, of, Subject } from 'rxjs';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { defer } from '@noemata/std/defer.ts';
import type { Scalar } from '@noemata/table/scalar.ts';
import { createInstanceEnv } from '../../nodes/testing/create_instance_env.ts';
import { Context } from '../context/context.ts';
import { BlockSuspendSignal } from '../engine_errors.ts';
import { Hooks } from '../hooks/hooks.ts';
import { Registry } from '../registry.ts';
import {
  QueryTaskModeContext,
  type QueryTaskMode,
} from '../../nodes/expressions/query/query_task_mode.ts';
import { compilingNodeContext } from './compiling_node_context.ts';
import type { ExecutionTracker } from './execution_tracker.ts';
import { createExpressionEnvironment } from './expression_environment.ts';
import { ExpressionInstance, type ExpressionInstanceClass } from './expression_instance.ts';
import { SwitchedOutput } from './switched_output.ts';
import { UpdateBatch } from './update_batch.ts';

/** Emits its input. */
class Echo extends ExpressionInstance<unknown, unknown> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);

  next(input: unknown): void {
    this.output$.next(of(input));
  }

  dispose(): void {
    this.output$.complete();
  }
}

function latest<T>(output$: Observable<T>): unknown {
  let value: unknown = 'none';
  output$.subscribe((next) => (value = next)).unsubscribe();
  return value;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ExpressionEnvironment', () => {
  test('creates an instance of the registered class', async () => {
    const { env, registry } = await createInstanceEnv([]);
    registry.registerValue('@expr/echo', Echo);
    await registry.get('@expr/echo');
    expect(env.create('@expr/echo')).toBeInstanceOf(Echo);
  });

  test.each([
    { mode: 'blocking', blocking: true },
    { mode: 'deferred', blocking: false },
  ] as const)(
    'a loading type keeps the latest input until its module loads ($mode)',
    async ({ mode, blocking }) => {
      const log: string[] = [];
      const executions: ExecutionTracker = {
        begin: (options) => {
          log.push(`begin ${String(options.blocking)}`);
          return () => log.push('end');
        },
      };
      const registry = new Registry<ExpressionInstanceClass>();
      registry.register('@expr/slow', async () => () => Echo);
      const context = new Context();
      context.set(QueryTaskModeContext, new BehaviorSubject<QueryTaskMode>(mode));
      const env = createExpressionEnvironment({
        batch: new UpdateBatch(),
        context,
        registry,
        executions,
        telemetry: compilingNodeContext('test'),
      });
      const instance = env.create('@expr/slow');
      instance.next('first');
      instance.next('second');
      const unsubscribed = [...log];
      // Each subscription before the load settles tracks the load once.
      const before = latest(instance.output$);
      const value = await firstValueFrom(instance.output$);

      expect({ unsubscribed, before, value, log }).toEqual({
        unsubscribed: [],
        before: 'none',
        value: 'second',
        log: [`begin ${String(blocking)}`, 'end', `begin ${String(blocking)}`, 'end'],
      });
      instance.dispose();
    },
  );

  test('withContext reads another context and keeps the registry', async () => {
    const { env, context } = await createInstanceEnv(['@expr/get_context']);
    const child = context.createChild();
    child.set('greeting', new BehaviorSubject('hello'));
    const scoped = env.withContext(child);
    const instance = scoped.create('@expr/get_context');
    instance.next('greeting');

    expect({
      same: env.withContext(context) === env,
      registry: scoped.registry === env.registry,
      value: latest(instance.output$),
    }).toEqual({ same: true, registry: true, value: 'hello' });
    instance.dispose();
  });

  test('evaluates an instance tree without hooks', async () => {
    const cycle = vi.spyOn(Hooks.prototype, 'cycle');
    const { env, context } = await createInstanceEnv([
      '@expr/combine_latest',
      '@expr/get_context',
      '@expr/literal',
      '@expr/scalar',
    ]);
    context.set('n', new BehaviorSubject<unknown>('3'));
    const instance = env.create('@expr/combine_latest');
    instance.next([
      { '@expr/scalar': { '@expr/get_context': 'n' } },
      { '@expr/literal': { '@expr/get_context': 'n' } },
      'plain',
    ]);
    const received: unknown[] = [];
    instance.output$.subscribe((value) => {
      const [scalar, ...rest] = value as [Scalar, ...unknown[]];
      received.push([scalar.value, ...rest]);
    });
    context.setBindingValue('n', '4');

    expect({ received, cycles: cycle.mock.calls.length }).toEqual({
      received: [
        ['3', { '@expr/get_context': 'n' }, 'plain'],
        ['4', { '@expr/get_context': 'n' }, 'plain'],
      ],
      cycles: 0,
    });
    instance.dispose();
  });

  test('changing one combine_latest item keeps its siblings subscribed', async () => {
    const { env, context } = await createInstanceEnv([
      '@expr/combine_latest',
      '@expr/get_context',
      '@expr/literal',
    ]);
    let subscriptions = 0;
    const a$ = new BehaviorSubject('a');
    context.set(
      'a',
      new Observable<string>((subscriber) => {
        subscriptions++;
        return a$.subscribe(subscriber);
      }),
    );
    const a = { '@expr/get_context': 'a' };
    const instance = env.create('@expr/combine_latest');
    instance.next([a, { '@expr/literal': 1 }]);
    const output$ = instance.output$;
    const received: unknown[] = [];
    output$.subscribe((value) => received.push(value));
    instance.next([a, { '@expr/literal': 2 }]);

    expect({ received, subscriptions, stable: output$ === instance.output$ }).toEqual({
      received: [
        ['a', 1],
        ['a', 2],
      ],
      subscriptions: 1,
      stable: true,
    });
    instance.dispose();
  });

  test('passes context changes through nested instances', async () => {
    // combine_latest → object → get_context
    const { env, context } = await createInstanceEnv([
      '@expr/combine_latest',
      '@expr/get_context',
      '@expr/literal',
      '@expr/object',
    ]);
    context.set('name', new BehaviorSubject<unknown>('Ada'));
    const instance = env.create('@expr/combine_latest');
    instance.next([
      { '@expr/object': { key: 'person', value: { '@expr/get_context': 'name' } } },
      { '@expr/get_context': 'name' },
    ]);
    const received: unknown[] = [];
    instance.output$.subscribe((value) => received.push(value));
    context.setBindingValue('name', 'Grace');

    expect(received).toEqual([
      [{ person: 'Ada' }, 'Ada'],
      [{ person: 'Grace' }, 'Ada'],
      [{ person: 'Grace' }, 'Grace'],
    ]);
    instance.dispose();
  });
});

/** Records inputs and throws each supplied suspension before emitting an input. */
function suspendingType(
  suspensions: BlockSuspendSignal[],
  inputs: unknown[],
): ExpressionInstanceClass {
  return class Suspending extends ExpressionInstance<unknown, unknown> {
    readonly output$ = new SwitchedOutput<unknown>(this.env.owner);

    next(input: unknown): void {
      inputs.push(input);
      const suspension = suspensions.shift();
      if (suspension !== undefined) {
        throw suspension;
      }
      this.output$.next(of(input));
    }

    dispose(): void {
      this.output$.complete();
    }
  };
}

/** Creates an environment with an asynchronously loaded `@expr/slow` type. */
function loadingEnvironment(type: ExpressionInstanceClass) {
  const registry = new Registry<ExpressionInstanceClass>();
  registry.register('@expr/slow', async () => () => type);
  const env = createExpressionEnvironment({
    batch: new UpdateBatch(),
    context: new Context(),
    registry,
    executions: { begin: () => () => {} },
    telemetry: compilingNodeContext('test'),
  });
  return { env, loaded: registry.get('@expr/slow') };
}

/** Reads the first value or error from `output$`, or returns `none` if it emits nothing. */
function outcome(output$: Observable<unknown>): unknown {
  let result: unknown = 'none';
  output$
    .subscribe({
      next: (value) => (result = { value }),
      error: (error: unknown) => (result = { error: (error as Error).name }),
    })
    .unsubscribe();
  return result;
}

describe('a type that suspends when its module has loaded', () => {
  test('receives the kept input again once the suspension promise settles', async () => {
    const ready = defer<void>();
    const inputs: unknown[] = [];
    const { env, loaded } = loadingEnvironment(
      suspendingType([new BlockSuspendSignal(ready.asPromise())], inputs),
    );
    const instance = env.create('@expr/slow');
    instance.next('input');
    await loaded;
    const suspended = outcome(instance.output$);
    ready.resolve();
    const value = await firstValueFrom(instance.output$);

    expect({ suspended, value, inputs }).toEqual({
      suspended: 'none',
      value: 'input',
      inputs: ['input', 'input'],
    });
    instance.dispose();
  });

  test('receives the kept input again once the slot it read is published', async () => {
    const slot$ = new Subject<void>();
    const inputs: unknown[] = [];
    const { env, loaded } = loadingEnvironment(
      suspendingType([new BlockSuspendSignal(null, slot$)], inputs),
    );
    const instance = env.create('@expr/slow');
    instance.next('input');
    await loaded;
    const suspended = outcome(instance.output$);
    slot$.next();
    // The retry runs in a later microtask.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect({ suspended, published: outcome(instance.output$), inputs }).toEqual({
      suspended: 'none',
      published: { value: 'input' },
      inputs: ['input', 'input'],
    });
    instance.dispose();
  });

  test.each(['promise', 'retry$'] as const)(
    'keeps an evaluation pending until the retried input is delivered (%s)',
    async (waitsOn) => {
      const ready = defer<void>();
      const slot$ = new Subject<void>();
      const signal =
        waitsOn === 'promise'
          ? new BlockSuspendSignal(ready.asPromise())
          : new BlockSuspendSignal(null, slot$);
      const { env, loaded } = loadingEnvironment(suspendingType([signal], []));
      const instance = env.create('@expr/slow');
      instance.next('input');
      await loaded;
      const evaluation = Promise.resolve(instance.evaluate());
      if (waitsOn === 'promise') {
        ready.resolve();
      } else {
        slot$.next();
      }

      await expect(evaluation).resolves.toBe('input');
      instance.dispose();
    },
  );

  test('fails instead of retrying a suspension that settled and repeats', async () => {
    const settled = new BlockSuspendSignal(Promise.resolve());
    const inputs: unknown[] = [];
    const { env, loaded } = loadingEnvironment(suspendingType([settled, settled], inputs));
    const instance = env.create('@expr/slow');
    instance.next('input');
    await loaded;
    // Lets the settled promise schedule the retry.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect({ outcome: outcome(instance.output$), inputs }).toEqual({
      outcome: { error: 'SuspensionStalledError' },
      inputs: ['input', 'input'],
    });
    instance.dispose();
  });

  test('fails on a suspension with nothing to wait on', async () => {
    const { env, loaded } = loadingEnvironment(suspendingType([new BlockSuspendSignal()], []));
    const instance = env.create('@expr/slow');
    instance.next('input');
    await loaded;

    expect(outcome(instance.output$)).toEqual({ error: 'SuspensionWithoutRetryError' });
    instance.dispose();
  });

  test('drops the retry after a newer input or disposal', async () => {
    const newer$ = new Subject<void>();
    const disposed$ = new Subject<void>();
    const inputs: unknown[] = [];
    const first = loadingEnvironment(
      suspendingType([new BlockSuspendSignal(null, newer$)], inputs),
    );
    const second = loadingEnvironment(
      suspendingType([new BlockSuspendSignal(null, disposed$)], inputs),
    );
    const replaced = first.env.create('@expr/slow');
    const disposed = second.env.create('@expr/slow');
    replaced.next('kept');
    disposed.next('disposed');
    await Promise.all([first.loaded, second.loaded]);
    replaced.next('newer');
    disposed.dispose();

    expect({
      inputs,
      value: outcome(replaced.output$),
      observed: [newer$.observed, disposed$.observed],
    }).toEqual({
      inputs: ['kept', 'disposed', 'newer'],
      value: { value: 'newer' },
      observed: [false, false],
    });
    replaced.dispose();
  });
});
