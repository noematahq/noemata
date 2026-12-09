import { describe, expect, test } from 'vitest';
import { BehaviorSubject, type Observable, of, map, switchAll, throwError } from 'rxjs';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { ReadableContext } from '../context/readable_context.ts';
import { ExpressionRegistryContext } from '../expression_registry_context.ts';
import { BlockSuspendSignal, ExpressionError } from '../engine_errors.ts';
import type { ExpressionEnvironment } from '../expressions/expression_environment.ts';
import {
  ExpressionInstance,
  type ExpressionInstanceClass,
} from '../expressions/expression_instance.ts';
import { ExpressionSlot } from '../expressions/expression_slot.ts';
import { SwitchedOutput } from '../expressions/switched_output.ts';
import { BlockRuntimeZone } from '../zone/zone.ts';
import { Context } from '../context/context.ts';
import { Registry } from '../registry.ts';
import { createCompilerEnv } from '../../nodes/testing/create_compiler_env.ts';
import { registerProbeExpression } from '../../nodes/testing/probe_expression.ts';
import { useReadableContext } from './use_readable_context.ts';
import { Hooks } from './hooks.ts';
import { scopeExpressionEnvironment } from './scope_expression_environment.ts';
import { useCompiler, type CompileFn } from './use_compiler.ts';

/**
 * An expression whose id the `Expression` union does not know.
 *
 * `Registry<ExpressionInstanceClass>` is keyed by plain string, so a test can
 * register a stub under any `@expr/*` id and exercise `useCompiler`'s scoping
 * and error attribution without dragging in a real expression type.
 * Production cannot: `createExpressionRegistry` derives its keys *from* the
 * union. `compile` is typed against the union — that is what lets it infer what
 * an expression yields — so the stub has to be asserted into it here.
 */
function fakeExpression(id: `@expr/${string}`, input: unknown = {}): Expression {
  return { [id]: input } as Expression;
}

/** Marks an instance that has not received an input. */
const UNSET: unique symbol = Symbol('unset');

/** An instance whose output follows `project(input)` for every changed input. */
abstract class Projecting<TInput> extends ExpressionInstance<TInput, unknown> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  private input: TInput | typeof UNSET = UNSET;

  next(input: TInput): void {
    if (input === this.input) {
      return;
    }
    this.input = input;
    this.output$.next(this.project(input));
  }

  dispose(): void {
    this.output$.complete();
  }

  protected abstract project(input: TInput): Observable<unknown>;
}

/** Emits the `value` field of its input. */
class ValueOf extends Projecting<Record<string, unknown>> {
  protected project(input: Record<string, unknown>): Observable<unknown> {
    return of(input['value']);
  }
}

/** Counts the inputs it projects in {@link nextCalls}. */
class CountsNext extends Projecting<unknown> {
  static nextCalls = 0;

  protected project(): Observable<unknown> {
    CountsNext.nextCalls++;
    return of('ok');
  }
}

function createTestEnv(types?: Record<string, ExpressionInstanceClass>) {
  const context = new Context();

  const registry = new Registry<ExpressionInstanceClass>();
  for (const [type, instanceClass] of Object.entries(types ?? {})) {
    registry.register(type, async () => () => instanceClass);
  }

  context.set(
    ExpressionRegistryContext,
    new BehaviorSubject<Registry<ExpressionInstanceClass>>(registry),
  );

  const zone = new BlockRuntimeZone({
    parent: null,
    onSettle: () => {},
    onInvalidate: () => {},
  });

  const hooks = new Hooks({ id: 'test', zone, context });

  return { context, registry, zone, hooks };
}

async function preloadAll(registry: Registry<ExpressionInstanceClass>, types: string[]) {
  await Promise.all(types.map((t) => registry.get(t)));
}

/**
 * `@expr/outer`: evaluates `{ '@expr/inner': { value } }` in a child slot and
 * prefixes its values with `outer(<prefix>)/`. The prefix is recomputed only
 * when it changes, and counted in {@link prefixes}.
 */
class Outer extends ExpressionInstance<Record<string, unknown>, unknown> {
  static prefixes = 0;
  readonly output$: Observable<unknown>;
  private readonly inner: ExpressionSlot<string>;
  private input: Record<string, unknown> | null = null;
  private prefixInput: unknown = UNSET;
  private prefix = '';

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.inner = new ExpressionSlot<string>(env);
    this.output$ = this.inner.output$.pipe(map((value) => `${this.prefix}${value}`));
  }

  next(input: Record<string, unknown>): void {
    if (input === this.input) {
      return;
    }
    this.input = input;
    if (input['prefix'] !== this.prefixInput) {
      Outer.prefixes++;
      this.prefixInput = input['prefix'];
      this.prefix = input['prefix'] === undefined ? '' : `outer(${String(input['prefix'])})/`;
    }
    this.inner.set(fakeExpression('@expr/inner', { value: input['value'] }));
  }

  dispose(): void {
    this.inner.dispose();
  }
}

/**
 * `@expr/inner`: emits `inner:<value>`. The text is recomputed only when the
 * value changes, and counted in {@link texts}.
 */
class Inner extends ExpressionInstance<Record<string, unknown>, string> {
  static texts = 0;
  readonly output$ = new SwitchedOutput<string>(this.env.owner);
  private value: unknown = UNSET;

  next(input: Record<string, unknown>): void {
    if (input['value'] === this.value) {
      return;
    }
    Inner.texts++;
    this.value = input['value'];
    this.output$.next(of(`inner:${String(input['value'])}`));
  }

  dispose(): void {
    this.output$.complete();
  }
}

function createNestedEnv() {
  Outer.prefixes = 0;
  Inner.texts = 0;
  return createTestEnv({ '@expr/inner': Inner, '@expr/outer': Outer });
}

describe('useCompiler', () => {
  test('compiles an expression and returns an Observable', async () => {
    const { hooks, registry } = createTestEnv({ '@expr/literal': ValueOf });
    await preloadAll(registry, ['@expr/literal']);

    let result$!: Observable<number>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<number>({ '@expr/literal': { value: 42 } }, compilationContext);
    });

    const values: number[] = [];
    result$.subscribe((v) => values.push(v));
    expect(values).toEqual([42]);

    hooks.dispose();
  });

  test('auto-keyed compilation works', async () => {
    const { hooks, registry } = createTestEnv({ '@expr/literal': ValueOf });
    await preloadAll(registry, ['@expr/literal']);

    const results: Observable<number>[] = [];
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      results.push(compile<number>({ '@expr/literal': { value: 1 } }, compilationContext));
      results.push(compile<number>({ '@expr/literal': { value: 2 } }, compilationContext));
    });

    const v1: number[] = [];
    const v2: number[] = [];
    results[0].subscribe((v) => v1.push(v));
    results[1].subscribe((v) => v2.push(v));
    expect(v1).toEqual([1]);
    expect(v2).toEqual([2]);

    hooks.dispose();
  });

  test('explicit key reuses its instance across cycles', async () => {
    CountsNext.nextCalls = 0;
    const { hooks, registry } = createTestEnv({ '@expr/test': CountsNext });
    await preloadAll(registry, ['@expr/test']);
    const input = {};

    const outputs: Observable<unknown>[] = [];
    // Cycles 1 and 2 pass the same input under one key.
    for (let cycle = 0; cycle < 2; cycle++) {
      hooks.cycle(() => {
        const compilationContext = useReadableContext();
        const compile = useCompiler();
        outputs.push(compile('stable', fakeExpression('@expr/test', input), compilationContext));
      });
    }
    expect(CountsNext.nextCalls).toBe(1);

    // Cycle 3 adds a new key without breaking the old one.
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      outputs.push(compile('stable', fakeExpression('@expr/test', input), compilationContext));
      compile('new', fakeExpression('@expr/test', input), compilationContext);
    });

    expect({
      nextCalls: CountsNext.nextCalls,
      stable: outputs[0] === outputs[1] && outputs[1] === outputs[2],
    }).toEqual({ nextCalls: 2, stable: true });

    hooks.dispose();
  });

  test('disposes child scopes for unused keys', async () => {
    CountsNext.nextCalls = 0;
    const { hooks, registry } = createTestEnv({ '@expr/test': CountsNext });
    await preloadAll(registry, ['@expr/test']);

    // Each cycle passes new inputs, so every compile call reaches an instance.

    // Cycle 1: compile with keys 'a' and 'b'.
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      compile('a', fakeExpression('@expr/test'), compilationContext);
      compile('b', fakeExpression('@expr/test'), compilationContext);
    });
    expect(CountsNext.nextCalls).toBe(2);

    // Cycle 2: only compile 'a'.
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      compile('a', fakeExpression('@expr/test'), compilationContext);
    });
    expect(CountsNext.nextCalls).toBe(3);

    // Cycle 3: re-add 'b'.
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      compile('a', fakeExpression('@expr/test'), compilationContext);
      compile('b', fakeExpression('@expr/test'), compilationContext);
    });
    expect(CountsNext.nextCalls).toBe(5);

    hooks.dispose();
  });

  test('applies overrides via ScopeOverlay', async () => {
    class ReadsOverride extends Projecting<unknown> {
      protected project(): Observable<unknown> {
        return this.env.context.get<string>('overrideKey').pipe(switchAll());
      }
    }
    const { hooks, registry, context } = createTestEnv({ '@expr/test': ReadsOverride });
    await preloadAll(registry, ['@expr/test']);

    context.set('overrideKey', new BehaviorSubject('original'));

    let result$!: Observable<string>;
    hooks.cycle(() => {
      const compile = useCompiler();
      result$ = compile<string>(
        fakeExpression('@expr/test'),
        new Map([['overrideKey', of('overridden')]]),
      );
    });

    const values: string[] = [];
    result$.subscribe((v) => values.push(v));
    expect(values).toEqual(['overridden']);

    hooks.dispose();
  });

  test('throws BlockSuspendSignal for a lazy-loaded type', () => {
    const { hooks, registry } = createTestEnv();

    registry.register('@expr/lazy', async () => () => ValueOf);

    expect(() => {
      hooks.cycle(() => {
        const compilationContext = useReadableContext();
        const compile = useCompiler();
        compile(fakeExpression('@expr/lazy'), compilationContext);
      });
    }).toThrow(BlockSuspendSignal);

    hooks.dispose();
  });

  test('re-keying: changing expression type under same key', async () => {
    let lastType = '';
    class A extends Projecting<unknown> {
      protected project(): Observable<unknown> {
        lastType = 'A';
        return of('result-A');
      }
    }
    class B extends Projecting<unknown> {
      protected project(): Observable<unknown> {
        lastType = 'B';
        return of('result-B');
      }
    }
    const { hooks, registry } = createTestEnv({ '@expr/a': A, '@expr/b': B });
    await preloadAll(registry, ['@expr/a', '@expr/b']);

    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      compile('shared', fakeExpression('@expr/a'), compilationContext);
    });
    expect(lastType).toBe('A');

    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      compile('shared', fakeExpression('@expr/b'), compilationContext);
    });
    expect(lastType).toBe('B');

    hooks.dispose();
  });

  test('nested compilation: an instance that evaluates a child expression', async () => {
    const { hooks, registry } = createNestedEnv();
    await preloadAll(registry, ['@expr/inner', '@expr/outer']);

    let result$!: Observable<string>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<string>(
        fakeExpression('@expr/outer', { value: 'test' }),
        compilationContext,
      );
    });

    const values: string[] = [];
    result$.subscribe((v) => values.push(v));
    expect(values).toEqual(['inner:test']);

    hooks.dispose();
  });

  test('nested compilation: a changed input evaluates the child again', async () => {
    const { hooks, registry } = createNestedEnv();
    await preloadAll(registry, ['@expr/inner', '@expr/outer']);

    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      compile<string>(fakeExpression('@expr/outer', { value: 'a' }), compilationContext);
    });
    expect(Inner.texts).toBe(1);

    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      compile<string>(fakeExpression('@expr/outer', { value: 'b' }), compilationContext);
    });
    expect(Inner.texts).toBe(2);

    hooks.dispose();
  });

  test('nested instances reuse an unchanged child across changed inputs', async () => {
    const { hooks, registry } = createNestedEnv();
    await preloadAll(registry, ['@expr/inner', '@expr/outer']);
    // A slot passes a changed input of the same type to its instance, as a
    // parent instance does for its children.
    const slot = new ExpressionSlot<string>(scopeExpressionEnvironment(hooks));
    const values: string[] = [];
    slot.output$.subscribe((v) => values.push(v));

    // 1: both values are computed.
    slot.set(fakeExpression('@expr/outer', { prefix: 'pfx', value: 'a' }));
    expect([Outer.prefixes, Inner.texts]).toEqual([1, 1]);
    expect(values).toEqual(['outer(pfx)/inner:a']);

    // 2: the same input parts → both are reused.
    slot.set(fakeExpression('@expr/outer', { prefix: 'pfx', value: 'a' }));
    expect([Outer.prefixes, Inner.texts]).toEqual([1, 1]);

    // 3: the outer part changes → the prefix is recomputed, the child stays.
    slot.set(fakeExpression('@expr/outer', { prefix: 'new', value: 'a' }));
    expect([Outer.prefixes, Inner.texts]).toEqual([2, 1]);

    // 4: the inner part changes → the child recomputes, the prefix stays.
    slot.set(fakeExpression('@expr/outer', { prefix: 'new', value: 'b' }));
    expect([Outer.prefixes, Inner.texts]).toEqual([2, 2]);
    expect(values.at(-1)).toBe('outer(new)/inner:b');

    slot.dispose();
    hooks.dispose();
  });

  test('nested compilation: a different outer key evaluates a new child', async () => {
    const { hooks, registry } = createNestedEnv();
    await preloadAll(registry, ['@expr/inner', '@expr/outer']);
    const input = { value: 'x' };

    // Cycle 1: the child computes its text.
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      compile<string>('key-A', fakeExpression('@expr/outer', input), compilationContext);
    });
    expect(Inner.texts).toBe(1);

    // Cycle 2: same key and input → the child is reused.
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      compile<string>('key-A', fakeExpression('@expr/outer', input), compilationContext);
    });
    expect(Inner.texts).toBe(1);

    // Cycle 3: different outer key → a new outer instance and child.
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      compile<string>('key-B', fakeExpression('@expr/outer', input), compilationContext);
    });
    expect(Inner.texts).toBe(2);

    hooks.dispose();
  });

  test('compile function has stable identity across cycles', async () => {
    const { hooks, registry } = createTestEnv({ '@expr/literal': ValueOf });
    await preloadAll(registry, ['@expr/literal']);

    const compileRefs: CompileFn[] = [];
    hooks.cycle(() => {
      compileRefs.push(useCompiler());
    });
    hooks.cycle(() => {
      compileRefs.push(useCompiler());
    });
    hooks.cycle(() => {
      compileRefs.push(useCompiler());
    });

    expect(compileRefs).toHaveLength(3);
    expect(compileRefs[0]).toBe(compileRefs[1]);
    expect(compileRefs[1]).toBe(compileRefs[2]);

    hooks.dispose();
  });
});

/** Instances of {@link Counted} in creation order. */
const counted: Counted[] = [];

/** Emits each input; records inputs, context, and disposal. */
class Counted extends ExpressionInstance<unknown, unknown> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  readonly inputs: unknown[] = [];
  disposed = false;

  constructor(env: ExpressionEnvironment) {
    super(env);
    counted.push(this);
  }

  get context(): ReadableContext {
    return this.env.context;
  }

  next(input: unknown): void {
    this.inputs.push(input);
    this.output$.next(input === 'fail' ? throwError(() => new Error('failed')) : of(input));
  }

  dispose(): void {
    this.disposed = true;
    this.output$.complete();
  }
}

function createBridgeEnv() {
  counted.length = 0;
  const context = new Context();
  const registry = new Registry<ExpressionInstanceClass>();
  registry.registerValue('@expr/counted', Counted);
  registry.registerValue(
    '@expr/subject',
    class extends ExpressionInstance<unknown, number> {
      readonly output$ = new BehaviorSubject(1);
      next(): void {}
      dispose(): void {}
    },
  );
  context.set(ExpressionRegistryContext, new BehaviorSubject(registry));
  const zone = new BlockRuntimeZone({
    parent: null,
    onSettle: () => {},
    onInvalidate: () => {},
  });
  const hooks = new Hooks({ id: 'test', zone, context });
  return { context, hooks };
}

describe('useCompiler with an instance class', () => {
  test('keeps the instance and the output identity across cycles with the same input', () => {
    const { hooks } = createBridgeEnv();
    const outputs: Observable<unknown>[] = [];
    for (const input of ['a', 'a']) {
      hooks.cycle(() => {
        outputs.push(useCompiler()(fakeExpression('@expr/counted', input), useReadableContext()));
      });
    }
    const received: unknown[] = [];
    outputs[1].subscribe((value) => received.push(value));

    expect({
      instances: counted.map((instance) => instance.inputs),
      stable: outputs[0] === outputs[1],
      received,
    }).toEqual({ instances: [['a', 'a']], stable: true, received: ['a'] });
    hooks.dispose();
  });

  test('passes a changed input to the same instance and keeps the output', () => {
    const { hooks } = createBridgeEnv();
    const outputs: Observable<unknown>[] = [];
    const received: unknown[] = [];
    for (const input of ['a', 'b']) {
      hooks.cycle(() => {
        outputs.push(useCompiler()(fakeExpression('@expr/counted', input), useReadableContext()));
      });
      if (outputs.length === 1) {
        outputs[0].subscribe((value) => received.push(value));
      }
    }

    expect({
      instances: counted.map((instance) => [instance.inputs, instance.disposed]),
      stable: outputs[0] === outputs[1],
      received,
    }).toEqual({
      instances: [[['a', 'b'], false]],
      stable: true,
      received: ['a', 'b'],
    });
    hooks.dispose();
  });

  test('recreates the instance when the expression type changes', () => {
    const { hooks } = createBridgeEnv();
    const outputs: Observable<unknown>[] = [];
    for (const type of ['@expr/counted', '@expr/subject', '@expr/counted'] as const) {
      hooks.cycle(() => {
        outputs.push(useCompiler()('k', fakeExpression(type, 'a'), useReadableContext()));
      });
    }
    expect({
      instances: counted.map((instance) => instance.disposed),
      distinct: new Set(outputs).size,
    }).toEqual({ instances: [true, false], distinct: 3 });
    hooks.dispose();
  });

  test('recreates the instance when the compile context changes', () => {
    const { hooks, context } = createBridgeEnv();
    const other = context.createChild();
    for (const compilationContext of [context, other]) {
      hooks.cycle(() => {
        useCompiler()('k', fakeExpression('@expr/counted', 'a'), compilationContext);
      });
    }
    expect(counted.map((instance) => [instance.disposed, instance.context === other])).toEqual([
      [true, false],
      [false, true],
    ]);
    hooks.dispose();
  });

  test('disposes the instance with the scope', () => {
    const { hooks } = createBridgeEnv();
    hooks.cycle(() => {
      useCompiler()(fakeExpression('@expr/counted', 'a'), useReadableContext());
    });
    hooks.dispose();
    expect(counted.map((instance) => instance.disposed)).toEqual([true]);
  });

  test('passes a Subject output through unwrapped', () => {
    const { hooks } = createBridgeEnv();
    let output$!: Observable<unknown>;
    hooks.cycle(() => {
      output$ = useCompiler()(fakeExpression('@expr/subject'), useReadableContext());
    });
    expect(output$).toBeInstanceOf(BehaviorSubject);
    hooks.dispose();
  });

  test('attributes output errors to the compiled expression', () => {
    const { hooks } = createBridgeEnv();
    const expression = fakeExpression('@expr/counted', 'fail');
    let output$!: Observable<unknown>;
    hooks.cycle(() => {
      output$ = useCompiler()(expression, useReadableContext());
    });
    let caught: unknown;
    output$.subscribe({ error: (error: unknown) => (caught = error) });
    expect(ExpressionError.is(caught) && caught.expression === expression).toBe(true);
    hooks.dispose();
  });
});

/**
 * `@expr/holder`: evaluates `value` in a child slot that it keeps across
 * inputs, and exposes the observable the slot follows as {@link child$}.
 */
class Holder extends ExpressionInstance<{ label: string; value: unknown }, string> {
  static current: Holder | null = null;
  static created = 0;
  readonly output$ = new SwitchedOutput<string>(this.env.owner);
  private readonly child: ExpressionSlot<unknown>;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.child = new ExpressionSlot<unknown>(env);
    Holder.current = this;
    Holder.created++;
  }

  get child$(): Observable<unknown> | null {
    return this.child.current$;
  }

  next(input: { label: string; value: unknown }): void {
    this.child.set(input.value as Expression);
    this.output$.next(of(input.label));
  }

  dispose(): void {
    this.child.dispose();
    this.output$.complete();
  }
}

async function createNestedStateEnv() {
  Holder.current = null;
  Holder.created = 0;
  const { hooks, registry } = await createCompilerEnv(['@expr/object', '@expr/state']);
  registry.registerValue('@expr/holder', Holder);
  const log = await registerProbeExpression(registry);
  /** Compiles `expression` under one key in a new cycle and returns its output. */
  const compile = (expression: Expression): Observable<unknown> => {
    let output$!: Observable<unknown>;
    hooks.cycle(() => {
      output$ = useCompiler()('root', expression, useReadableContext());
    });
    return output$;
  };
  return { hooks, log, compile };
}

/** An `@expr/object` under `key` whose value is `value`, built anew on each call. */
function objectOf(key: string, value: Expression): Expression {
  return { '@expr/object': { key, value } } as Expression;
}

describe('useCompiler with a changed root input', () => {
  test('keeps the subscriptions of unchanged nested parts', async () => {
    const { hooks, log, compile } = await createNestedStateEnv();
    const values: unknown[] = [];
    const first$ = compile(objectOf('a', fakeExpression('@expr/probe', 'x')));
    first$.subscribe((value) => values.push(value));
    const second$ = compile(objectOf('b', fakeExpression('@expr/probe', 'x')));

    expect({ log, values, stable: first$ === second$ }).toEqual({
      log: { created: { x: 1 }, subscribed: { x: 1 } },
      values: [{ a: 'x' }, { b: 'x' }],
      stable: true,
    });
    hooks.dispose();
  });

  test('a nested @expr/state keeps its value while its own definition is unchanged', async () => {
    const { hooks, compile } = await createNestedStateEnv();
    const holder = (label: string, defaults: number): Expression =>
      fakeExpression('@expr/holder', {
        label,
        value: { '@expr/state': { defaults, schema: { type: 'number' } } },
      });
    compile(holder('a', 1));
    const subject = Holder.current!.child$ as BehaviorSubject<unknown>;
    subject.next(5);
    // Equal JSON in new objects, as a re-read file produces: the value stays.
    compile(holder('b', 1));
    const kept = subject.value;
    // Changed defaults: the value resets to the new default.
    compile(holder('b', 2));

    expect({
      kept,
      reset: subject.value,
      same: Holder.current!.child$ === subject,
      holders: Holder.created,
    }).toEqual({ kept: 5, reset: 2, same: true, holders: 1 });
    hooks.dispose();
  });
});
