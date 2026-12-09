import { describe, expect, test } from 'vitest';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { ExpressionEnvironment } from '../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../runtime/expressions/expression_slot.ts';
import type { SourceStream } from '../../runtime/expressions/expression_source.ts';
import { Stages } from '../../runtime/expressions/stages.ts';
import { createInstanceEnv } from '../testing/create_instance_env.ts';

interface PairInput {
  left: AbstractExpression;
  right: AbstractExpression;
}

/**
 * Registers `@expr/test_pair`, whose value is the value of `left` when it
 * equals the value of `right`, and which fails otherwise. `computed` records
 * every pair it computes.
 */
async function createPairEnv(types: string[]) {
  const computed: [unknown, unknown][] = [];
  class PairExpression extends ExpressionInstance<PairInput, unknown> {
    readonly output$: SourceStream<unknown>;
    private readonly left: ExpressionSlot<unknown>;
    private readonly right: ExpressionSlot<unknown>;
    private readonly stages: Stages;

    constructor(env: ExpressionEnvironment) {
      super(env);
      this.left = new ExpressionSlot(env);
      this.right = new ExpressionSlot(env);
      this.stages = new Stages(env);
      this.output$ = this.stages.map(
        [this.left, this.right],
        (left, right) => {
          computed.push([left, right]);
          if (left !== right) {
            throw new Error(`${String(left)} differs from ${String(right)}`);
          }
          return left;
        },
        { share: 'replay' },
      );
    }

    next(input: PairInput): void {
      this.left.set(input.left);
      this.right.set(input.right);
    }

    dispose(): void {
      this.left.dispose();
      this.right.dispose();
      this.stages.dispose();
    }
  }
  const instanceEnv = await createInstanceEnv(types);
  instanceEnv.registry.registerValue('@expr/test_pair', PairExpression);
  return { ...instanceEnv, computed };
}

/** The values and errors that a slot set to `first` and then `second` emits. */
function outcomesOf(
  env: ExpressionEnvironment,
  first: AbstractExpression,
  second: AbstractExpression,
): unknown[] {
  const slot = new ExpressionSlot<unknown>(env);
  const outcomes: unknown[] = [];
  slot.set(first);
  const subscription = slot.output$.subscribe({
    next: (value) => outcomes.push(value),
    error: (error: unknown) => outcomes.push({ error: String(error) }),
  });
  slot.set(second);
  subscription.unsubscribe();
  slot.dispose();
  return outcomes;
}

const literal = (value: unknown): AbstractExpression => ({ '@expr/literal': value });
const getContext = (key: string): AbstractExpression => ({ '@expr/get_context': key });

describe('dependents of one in-place change', () => {
  test('an instance computes once from two parts that both change', async () => {
    const { env, computed } = await createPairEnv(['@expr/literal']);
    const pair = (value: number) => ({
      '@expr/test_pair': { left: literal(value), right: literal(value) },
    });

    expect({ outcomes: outcomesOf(env, pair(1), pair(2)), computed }).toEqual({
      outcomes: [1, 2],
      computed: [
        [1, 1],
        [2, 2],
      ],
    });
  });

  test('two reads of one `@expr/context` entry compute once from its new value', async () => {
    const { env, computed } = await createPairEnv([
      '@expr/context',
      '@expr/get_context',
      '@expr/literal',
    ]);
    const scoped = (value: number) => ({
      '@expr/context': {
        extend: { v: literal(value) },
        expression: { '@expr/test_pair': { left: getContext('v'), right: getContext('v') } },
      },
    });

    expect({ outcomes: outcomesOf(env, scoped(1), scoped(2)), computed }).toEqual({
      outcomes: [1, 2],
      computed: [
        [1, 1],
        [2, 2],
      ],
    });
  });

  test('a read of an `@expr/context` entry and of a sibling entry over it compute once', async () => {
    const { env, computed } = await createPairEnv([
      '@expr/context',
      '@expr/get_context',
      '@expr/literal',
    ]);
    const scoped = (value: number) => ({
      '@expr/context': {
        extend: { v: literal(value), w: getContext('v') },
        expression: { '@expr/test_pair': { left: getContext('v'), right: getContext('w') } },
      },
    });

    expect({ outcomes: outcomesOf(env, scoped(1), scoped(2)), computed }).toEqual({
      outcomes: [1, 2],
      computed: [
        [1, 1],
        [2, 2],
      ],
    });
  });

  test('an `@expr/resolve` part and a sibling of it compute once', async () => {
    const { env, computed } = await createPairEnv(['@expr/literal', '@expr/resolve']);
    const resolved = (value: number) => ({
      '@expr/test_pair': { left: { '@expr/resolve': literal(value) }, right: literal(value) },
    });

    expect({ outcomes: outcomesOf(env, resolved(1), resolved(2)), computed }).toEqual({
      outcomes: [1, 2],
      computed: [
        [1, 1],
        [2, 2],
      ],
    });
  });
});
