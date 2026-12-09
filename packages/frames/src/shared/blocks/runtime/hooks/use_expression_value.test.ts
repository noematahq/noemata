import { describe, expect, test } from 'vitest';
import { BehaviorSubject, of } from 'rxjs';
import type { Expressible } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { ExpressionRegistryContext } from '../expression_registry_context.ts';
import {
  ExpressionInstance,
  type ExpressionInstanceClass,
} from '../expressions/expression_instance.ts';
import { SwitchedOutput } from '../expressions/switched_output.ts';
import { BlockRuntimeZone } from '../zone/zone.ts';
import { Context } from '../context/context.ts';
import { Registry } from '../registry.ts';
import { resolved } from '../async_value.ts';
import { Hooks } from './hooks.ts';
import { useExpressionValue } from './use_expression_value.ts';

/** Emits the `value` field of its input. */
class ValueOf extends ExpressionInstance<Record<string, unknown>, unknown> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);

  next(input: Record<string, unknown>): void {
    this.output$.next(of(input['value']));
  }

  dispose(): void {
    this.output$.complete();
  }
}

/** Returns an instance class that emits `value` for every input. */
function constant(value: unknown): ExpressionInstanceClass {
  return class extends ExpressionInstance {
    readonly output$ = of(value);

    next(): void {}

    dispose(): void {}
  };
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

describe('useExpressionValue', () => {
  test('returns resolved value for raw (non-expression) input', async () => {
    const { hooks, registry } = createTestEnv({ '@expr/literal': constant('unused') });
    await preloadAll(registry, ['@expr/literal']);

    let result!: ReturnType<typeof useExpressionValue<string>>;
    hooks.cycle(() => {
      result = useExpressionValue<string>('hello');
    });

    expect(result).toEqual(resolved('hello'));
    hooks.dispose();
  });

  test('returns resolved(undefined) for undefined input', async () => {
    const { hooks, registry } = createTestEnv({ '@expr/literal': constant(0) });
    await preloadAll(registry, ['@expr/literal']);

    let result!: ReturnType<typeof useExpressionValue<string>>;
    hooks.cycle(() => {
      result = useExpressionValue<string>(undefined);
    });

    expect(result).toEqual(resolved(undefined));
    hooks.dispose();
  });

  test('resolves an expression through its instance', async () => {
    const { hooks, registry } = createTestEnv({ '@expr/literal': ValueOf });
    await preloadAll(registry, ['@expr/literal']);

    let result!: ReturnType<typeof useExpressionValue<number>>;
    hooks.cycle(() => {
      result = useExpressionValue<number>({ '@expr/literal': { value: 42 } });
    });

    expect(result).toEqual(resolved(42));
    hooks.dispose();
  });

  test('throws while the expression type is not yet loaded', () => {
    const { hooks, registry } = createTestEnv();
    registry.register('@expr/lazy', async () => () => constant('ok'));

    // Not preloaded, so the registry entry is a Promise.
    // useCompiler will throw BlockSuspendSignal, which means
    // the hooks abort and the cycle throws. The engine normally
    // catches this, but in unit tests we verify it throws.
    expect(() => {
      hooks.cycle(() => {
        useExpressionValue({ '@expr/lazy': {} } as unknown as Expressible<string>);
      });
    }).toThrow();

    hooks.dispose();
  });

  test('switching from expression to raw value does not cause HookCountMismatchError', async () => {
    const { hooks, registry } = createTestEnv({ '@expr/literal': ValueOf });
    await preloadAll(registry, ['@expr/literal']);

    // Cycle 1: expression value.
    let result!: ReturnType<typeof useExpressionValue<string>>;
    hooks.cycle(() => {
      result = useExpressionValue<string>({ '@expr/literal': { value: 'from-expr' } });
    });
    expect(result).toEqual(resolved('from-expr'));

    // Cycle 2: raw value — must NOT throw HookCountMismatchError.
    hooks.cycle(() => {
      result = useExpressionValue<string>('raw-value');
    });
    expect(result).toEqual(resolved('raw-value'));

    hooks.dispose();
  });

  test('switching from raw value to expression does not cause HookCountMismatchError', async () => {
    const { hooks, registry } = createTestEnv({ '@expr/literal': ValueOf });
    await preloadAll(registry, ['@expr/literal']);

    // Cycle 1: raw value.
    let result!: ReturnType<typeof useExpressionValue<string>>;
    hooks.cycle(() => {
      result = useExpressionValue<string>('raw-value');
    });
    expect(result).toEqual(resolved('raw-value'));

    // Cycle 2: expression — must NOT throw HookCountMismatchError.
    hooks.cycle(() => {
      result = useExpressionValue<string>({ '@expr/literal': { value: 'from-expr' } });
    });
    expect(result).toEqual(resolved('from-expr'));

    hooks.dispose();
  });

  test('switching from undefined to expression does not cause HookCountMismatchError', async () => {
    const { hooks, registry } = createTestEnv({ '@expr/literal': ValueOf });
    await preloadAll(registry, ['@expr/literal']);

    // Cycle 1: undefined.
    let result!: ReturnType<typeof useExpressionValue<string>>;
    hooks.cycle(() => {
      result = useExpressionValue<string>(undefined);
    });
    expect(result).toEqual(resolved(undefined));

    // Cycle 2: expression.
    hooks.cycle(() => {
      result = useExpressionValue<string>({ '@expr/literal': { value: 'hello' } });
    });
    expect(result).toEqual(resolved('hello'));

    hooks.dispose();
  });

  test('memoizes resolved AsyncValue for unchanged raw values', async () => {
    const { hooks, registry } = createTestEnv({ '@expr/literal': constant('unused') });
    await preloadAll(registry, ['@expr/literal']);

    const results: ReturnType<typeof useExpressionValue<string>>[] = [];

    // Cycle 1: raw value.
    hooks.cycle(() => {
      results.push(useExpressionValue<string>('stable'));
    });

    // Cycle 2: same raw value — should return same object by reference.
    hooks.cycle(() => {
      results.push(useExpressionValue<string>('stable'));
    });

    // Cycle 3: different raw value — should return a new object.
    hooks.cycle(() => {
      results.push(useExpressionValue<string>('changed'));
    });

    expect(results[0]).toBe(results[1]); // same reference
    expect(results[1]).not.toBe(results[2]); // different reference
    expect(results[2]).toEqual(resolved('changed'));

    hooks.dispose();
  });

  test('memoizes resolved AsyncValue for unchanged undefined', async () => {
    const { hooks, registry } = createTestEnv({ '@expr/literal': constant(0) });
    await preloadAll(registry, ['@expr/literal']);

    const results: ReturnType<typeof useExpressionValue<string>>[] = [];

    hooks.cycle(() => {
      results.push(useExpressionValue<string>(undefined));
    });

    hooks.cycle(() => {
      results.push(useExpressionValue<string>(undefined));
    });

    expect(results[0]).toBe(results[1]); // same reference

    hooks.dispose();
  });
});
