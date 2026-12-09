import {
  BehaviorSubject,
  combineLatest,
  map,
  of,
  skip,
  Subject,
  throwError,
  type Observable,
  type Subscription,
} from 'rxjs';
import { describe, expect, test } from 'vitest';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import { combinedListExpression } from '../../nodes/expressions/combined_list_expression.ts';
import { KeyedSlots } from '../../util/keyed_slots.ts';
import { Context } from '../context/context.ts';
import { BlockSuspendSignal, ExpressionError } from '../engine_errors.ts';
import { Registry } from '../registry.ts';
import { compilingNodeContext } from './compiling_node_context.ts';
import { untrackedExecutions } from './execution_tracker.ts';
import { createExpressionEnvironment } from './expression_environment.ts';
import { ExpressionInstance, type ExpressionInstanceClass } from './expression_instance.ts';
import { ExpressionSlot } from './expression_slot.ts';
import { SwitchedOutput } from './switched_output.ts';
import { UpdateBatch } from './update_batch.ts';

/** Instances of {@link Probe} in creation order, with what each received. */
let probes: Probe[] = [];

/** Emits `input` and records its inputs and disposal. */
class Probe extends ExpressionInstance {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  readonly inputs: unknown[] = [];
  disposed = false;

  constructor(...args: ConstructorParameters<typeof ExpressionInstance>) {
    super(...args);
    probes.push(this);
  }

  next(input: unknown): void {
    this.inputs.push(input);
    this.output$.next(of(input));
  }

  dispose(): void {
    this.disposed = true;
    this.output$.complete();
  }
}

/** Fails its output with the error named by its input. */
class Failing extends ExpressionInstance {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);

  next(input: unknown): void {
    this.output$.next(
      input === 'suspend'
        ? throwError(() => new BlockSuspendSignal())
        : throwError(() => new Error(String(input))),
    );
  }

  dispose(): void {
    this.output$.complete();
  }
}

/** The subject of each name that `@expr/later` follows; reset by {@link createEnv}. */
let later: Record<string, Subject<unknown>> = {};

/** Follows the subject of the name in its input, which emits when the test calls `next`. */
class Later extends ExpressionInstance<string> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);

  next(name: string): void {
    this.output$.next((later[name] ??= new Subject<unknown>()));
  }

  dispose(): void {
    this.output$.complete();
  }
}

/** The values of its input record's entries, each evaluated in a {@link KeyedSlots} slot. */
class Keyed extends ExpressionInstance<Record<string, unknown>> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  private readonly slots = new KeyedSlots(this.env);

  next(input: Record<string, unknown>): void {
    const keys = Object.keys(input);
    const outputs = keys.map((key) => this.slots.evaluate(key, input[key]));
    this.output$.next(
      combineLatest(outputs).pipe(
        map((values) => Object.fromEntries(keys.map((key, i) => [key, values[i]]))),
      ),
    );
  }

  dispose(): void {
    this.slots.dispose();
    this.output$.complete();
  }
}

/** Writes its input to the `signal` context binding, then emits it. */
class Writer extends ExpressionInstance {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);

  next(input: unknown): void {
    (this.env.context as Context).setBindingValue('signal', input);
    this.output$.next(of(input));
  }

  dispose(): void {
    this.output$.complete();
  }
}

/**
 * Emits `'initial'`, and switches its output to a source that has not
 * emitted on every later value of the `signal` context binding.
 */
class Switcher extends ExpressionInstance {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  private subscription: Subscription | null = null;

  next(): void {
    this.output$.next(of('initial'));
    this.subscription ??= this.env.context
      .value$('signal')
      .pipe(skip(1))
      .subscribe(() => this.output$.next(new Subject<unknown>()));
  }

  dispose(): void {
    this.subscription?.unsubscribe();
    this.output$.complete();
  }
}

function createEnv() {
  probes = [];
  later = {};
  const registry = new Registry<ExpressionInstanceClass>();
  registry.registerValue('@expr/a', Probe);
  registry.registerValue('@expr/b', Probe);
  registry.registerValue('@expr/failing', Failing);
  registry.registerValue('@expr/later', Later);
  registry.registerValue('@expr/keyed', Keyed);
  registry.registerValue(
    '@expr/listed',
    combinedListExpression((values) => values),
  );
  registry.registerValue('@expr/writer', Writer);
  registry.registerValue('@expr/switcher', Switcher);
  const context = new Context();
  context.set('signal', new BehaviorSubject<unknown>(null));
  return createExpressionEnvironment({
    batch: new UpdateBatch(),
    context,
    registry,
    executions: untrackedExecutions,
    telemetry: compilingNodeContext('test'),
  });
}

/** Records the values of `slot.output$`. */
function recordSlot(slot: ExpressionSlot) {
  const received: unknown[] = [];
  const subscription = slot.output$.subscribe((value) => received.push(value));
  return { received, subscription };
}

function latest<T>(output$: Observable<T>): unknown {
  let value: unknown = 'none';
  output$
    .subscribe({
      next: (next) => (value = next),
      error: (error: unknown) => (value = { error }),
    })
    .unsubscribe();
  return value;
}

function summary() {
  return probes.map((probe) => ({ inputs: probe.inputs, disposed: probe.disposed }));
}

describe('ExpressionSlot', () => {
  test('a literal emits the literal', () => {
    const slot = new ExpressionSlot(createEnv());
    slot.set(5);
    expect(latest(slot.output$)).toBe(5);
  });

  test('the previous value is a no-op', () => {
    const slot = new ExpressionSlot(createEnv());
    const expression = { '@expr/a': 1 };
    slot.set(expression);
    slot.set(expression);
    expect(summary()).toEqual([{ inputs: [1], disposed: false }]);
  });

  test('an expression of the same type reuses the instance', () => {
    const slot = new ExpressionSlot(createEnv());
    const output$ = slot.output$;
    slot.set({ '@expr/a': 1 });
    slot.set({ '@expr/a': 2 });
    expect({
      summary: summary(),
      value: latest(slot.output$),
      stable: output$ === slot.output$,
    }).toEqual({ summary: [{ inputs: [1, 2], disposed: false }], value: 2, stable: true });
  });

  test('a different type disposes the instance and creates a new one', () => {
    const slot = new ExpressionSlot(createEnv());
    slot.set({ '@expr/a': 1 });
    slot.set({ '@expr/b': 2 });
    expect(summary()).toEqual([
      { inputs: [1], disposed: true },
      { inputs: [2], disposed: false },
    ]);
  });

  test('replace starts a fresh instance for a different value of the same type', () => {
    const slot = new ExpressionSlot(createEnv());
    const first = { '@expr/a': 1 };
    slot.replace(first);
    slot.replace(first);
    slot.replace({ '@expr/a': 2 });
    expect(summary()).toEqual([
      { inputs: [1], disposed: true },
      { inputs: [2], disposed: false },
    ]);
  });

  test('a passed instance is followed and not disposed', () => {
    const env = createEnv();
    const passed = env.create('@expr/a');
    passed.next('passed');
    const slot = new ExpressionSlot(env);
    slot.set(passed);
    const followed = latest(slot.output$);
    slot.set(1);
    slot.dispose();
    expect({ followed, summary: summary() }).toEqual({
      followed: 'passed',
      summary: [{ inputs: ['passed'], disposed: false }],
    });
  });

  test('current$ is the followed observable', () => {
    const subject = new BehaviorSubject(1);
    const env = createEnv();
    const passed = new (class extends ExpressionInstance<unknown, number> {
      readonly output$ = subject;
      next(): void {}
      dispose(): void {}
    })(env);
    const slot = new ExpressionSlot<number>(env);
    slot.set(passed);
    expect(slot.current$).toBe(subject);
  });

  test('instance errors are attributed to the expression; suspensions pass through', () => {
    const slot = new ExpressionSlot(createEnv());
    const expression: AbstractExpression = { '@expr/failing': 'boom' };
    slot.set(expression);
    const failed = latest(slot.output$) as { error: ExpressionError };
    slot.set({ '@expr/failing': 'suspend' });
    const suspended = latest(slot.output$) as { error: unknown };

    expect(ExpressionError.is(failed.error)).toBe(true);
    expect(failed.error.expression).toBe(expression);
    expect(BlockSuspendSignal.is(suspended.error)).toBe(true);
  });

  test('a throwing instance is attributed and the same value retries', () => {
    const env = createEnv();
    let throws = true;
    env.registry.registerValue(
      '@expr/throws',
      class extends ExpressionInstance {
        readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
        next(input: unknown): void {
          if (throws) {
            throw new Error('not yet');
          }
          this.output$.next(of(input));
        }
        dispose(): void {}
      },
    );
    const slot = new ExpressionSlot(env);
    const expression = { '@expr/throws': 'ok' };
    let caught: unknown;
    try {
      slot.set(expression);
    } catch (error) {
      caught = error;
    }
    throws = false;
    slot.set(expression);

    expect(ExpressionError.is(caught) && caught.expression === expression).toBe(true);
    expect(latest(slot.output$)).toBe('ok');
  });

  test('dispose disposes the owned instance and completes the output', () => {
    const slot = new ExpressionSlot(createEnv());
    slot.set({ '@expr/a': 1 });
    let completed = false;
    slot.output$.subscribe({ complete: () => (completed = true) });
    slot.dispose();
    expect({ completed, summary: summary() }).toEqual({
      completed: true,
      summary: [{ inputs: [1], disposed: true }],
    });
  });
});

describe('ExpressionSlot updates', () => {
  test('a pending child in a KeyedSlots slot holds the new value until it emits', () => {
    const slot = new ExpressionSlot(createEnv());
    slot.set({ '@expr/keyed': { x: { '@expr/a': 'x1' }, y: { '@expr/a': 'y1' } } });
    const { received, subscription } = recordSlot(slot);
    slot.set({ '@expr/keyed': { x: { '@expr/later': 'x2' }, y: { '@expr/a': 'y2' } } });
    const pending = [...received];
    later.x2.next('x2');

    expect({ pending, received }).toEqual({
      pending: [{ x: 'x1', y: 'y1' }],
      received: [
        { x: 'x1', y: 'y1' },
        { x: 'x2', y: 'y2' },
      ],
    });
    subscription.unsubscribe();
    slot.dispose();
  });

  test('a pending child of a nested slot list holds the new value until it emits', () => {
    const slot = new ExpressionSlot(createEnv());
    slot.set({ '@expr/listed': [{ '@expr/listed': [{ '@expr/a': 1 }] }, { '@expr/a': 2 }] });
    const { received, subscription } = recordSlot(slot);
    slot.set({ '@expr/listed': [{ '@expr/listed': [{ '@expr/later': 'n' }] }, { '@expr/a': 3 }] });
    const pending = [...received];
    later.n.next(4);

    expect({ pending, received }).toEqual({
      pending: [[[1], 2]],
      received: [
        [[1], 2],
        [[4], 3],
      ],
    });
    subscription.unsubscribe();
    slot.dispose();
  });

  test('another slot that a subscriber of a context write sets does not hold the change', () => {
    const env = createEnv();
    const writer = new ExpressionSlot(env);
    writer.set({ '@expr/keyed': { x: { '@expr/writer': 1 }, y: { '@expr/a': 'y1' } } });
    const { received, subscription } = recordSlot(writer);
    const other = new ExpressionSlot(env);
    other.set({ '@expr/a': 'other' });
    const otherSubscription = other.output$.subscribe();
    const contextSubscription = env.context
      .value$('signal')
      .pipe(skip(1))
      .subscribe(() => other.set({ '@expr/later': 'other' }));
    writer.set({ '@expr/keyed': { x: { '@expr/writer': 2 }, y: { '@expr/a': 'y2' } } });

    expect(received).toEqual([
      { x: 1, y: 'y1' },
      { x: 2, y: 'y2' },
    ]);
    contextSubscription.unsubscribe();
    otherSubscription.unsubscribe();
    subscription.unsubscribe();
    writer.dispose();
    other.dispose();
  });

  test('an instance of another slot that switches on a context write in next does not hold the change', () => {
    const env = createEnv();
    const writer = new ExpressionSlot(env);
    writer.set({ '@expr/keyed': { x: { '@expr/writer': 1 }, y: { '@expr/a': 'y1' } } });
    const { received, subscription } = recordSlot(writer);
    const other = new ExpressionSlot(env);
    other.set({ '@expr/switcher': null });
    const otherSubscription = other.output$.subscribe();
    writer.set({ '@expr/keyed': { x: { '@expr/writer': 2 }, y: { '@expr/a': 'y2' } } });

    expect(received).toEqual([
      { x: 1, y: 'y1' },
      { x: 2, y: 'y2' },
    ]);
    otherSubscription.unsubscribe();
    subscription.unsubscribe();
    writer.dispose();
    other.dispose();
  });
});
