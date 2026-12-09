import { BehaviorSubject, firstValueFrom, of, throwError, type Observable } from 'rxjs';
import { describe, expect, test } from 'vitest';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { Context } from '../context/context.ts';
import { ExpressionRegistryContext } from '../expression_registry_context.ts';
import {
  ExpressionInstance,
  type ExpressionInstanceClass,
} from '../expressions/expression_instance.ts';
import { SwitchedOutput } from '../expressions/switched_output.ts';
import { Registry } from '../registry.ts';
import { BlockRuntimeZone } from '../zone/zone.ts';
import { useReadableContext } from './use_readable_context.ts';
import { Hooks } from './hooks.ts';
import type { CompilableExpression } from './use_compiled_expressions.ts';
import { useCompiledExpressions } from './use_compiled_expressions.ts';

/**
 * `compile` is typed against the `Expression` union so it can infer what an
 * expression yields, so a stub registered under a test-only id has to be
 * asserted into it — same as `use_compiler.test.ts`.
 */
function expression(id: `@expr/${string}`, value: unknown): Expression {
  return { [id]: { value } } as Expression;
}

/** Captures its first input and keeps emitting it — a stand-in for `@expr/state`. */
class Sticky extends ExpressionInstance<Record<string, unknown>, unknown> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  private first: unknown = undefined;

  next(input: Record<string, unknown>): void {
    if (this.first === undefined) {
      this.first = input['value'];
      this.output$.next(of(this.first));
    }
  }

  dispose(): void {
    this.output$.complete();
  }
}

class ThrowsOnNext extends ExpressionInstance {
  readonly output$ = of();

  next(): void {
    throw new Error('boom');
  }

  dispose(): void {}
}

class ThrowsOnStream extends ExpressionInstance {
  readonly output$ = throwError(() => new Error('later'));

  next(): void {}

  dispose(): void {}
}

async function createTestEnv() {
  const context = new Context();
  const registry = new Registry<ExpressionInstanceClass>();
  const types: Record<string, ExpressionInstanceClass> = {
    '@expr/sticky': Sticky,
    '@expr/throws_on_compile': ThrowsOnNext,
    '@expr/throws_on_stream': ThrowsOnStream,
  };
  for (const [type, instanceClass] of Object.entries(types)) {
    registry.register(type, async () => () => instanceClass);
  }
  context.set(ExpressionRegistryContext, new BehaviorSubject(registry));

  const zone = new BlockRuntimeZone({
    parent: null,
    onSettle: () => {},
    onInvalidate: () => {},
  });
  const hooks = new Hooks({ id: 'test', zone, context });

  await Promise.all(Object.keys(types).map((type) => registry.get(type)));
  return { hooks };
}

/** Cycle once and read the first emission of every compiled entry. */
async function cycleAndRead(
  hooks: Hooks,
  entries: CompilableExpression[],
): Promise<{ values: unknown[]; compiled: Array<Observable<unknown>> }> {
  const compiled = hooks.cycle(() =>
    useCompiledExpressions(entries, [entries], useReadableContext()),
  );
  const values = await Promise.all(compiled.map((value$) => firstValueFrom(value$)));
  return { values, compiled };
}

describe('useCompiledExpressions', () => {
  test('returns one observable per entry, in order', async () => {
    const { hooks } = await createTestEnv();

    const { values } = await cycleAndRead(hooks, [
      { path: '[0]', expression: expression('@expr/sticky', 'a') },
      { path: '[1]', expression: expression('@expr/sticky', 'b') },
    ]);

    expect(values).toEqual(['a', 'b']);
  });

  test('reuses the compiled observable while the input at a position is unchanged', async () => {
    const { hooks } = await createTestEnv();
    // Held across both cycles: `deps` is what tells the hook the entries were
    // not rebuilt, exactly as a caller's `useMemo`'d plan does.
    const entries = [{ path: '[0]', expression: expression('@expr/sticky', 'a') }];

    const first = await cycleAndRead(hooks, entries);
    const second = await cycleAndRead(hooks, entries);

    expect(second.compiled[0]).toBe(first.compiled[0]);
  });

  /**
   * A positional path is reused by whatever moves into it, so the compiler
   * state of a removed entry must not survive into the entry that takes its
   * slot — the whole reason the scope is keyed by identity rather than path.
   */
  test('resets the compiler scope when the input at a position changes', async () => {
    const { hooks } = await createTestEnv();

    await cycleAndRead(hooks, [
      { path: '[0]', expression: expression('@expr/sticky', 'a') },
      { path: '[1]', expression: expression('@expr/sticky', 'b') },
    ]);
    const { values } = await cycleAndRead(hooks, [
      { path: '[0]', expression: expression('@expr/sticky', 'b') },
    ]);

    expect(values).toEqual(['b']);
  });

  test('attributes a synchronous compile failure to the authored path', async () => {
    const { hooks } = await createTestEnv();

    expect(() =>
      hooks.cycle(() =>
        useCompiledExpressions(
          [{ path: 'marks[1].x', expression: expression('@expr/throws_on_compile', null) }],
          [],
          useReadableContext(),
        ),
      ),
    ).toThrow('`marks[1].x`: boom');
  });

  test('attributes a stream failure to the authored path', async () => {
    const { hooks } = await createTestEnv();

    const compiled = hooks.cycle(() =>
      useCompiledExpressions(
        [{ path: 'marks[1].x', expression: expression('@expr/throws_on_stream', null) }],
        [],
        useReadableContext(),
      ),
    );

    await expect(firstValueFrom(compiled[0]!)).rejects.toThrow('`marks[1].x`: later');
  });
});
