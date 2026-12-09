import { BehaviorSubject, Subject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import { ExpressionSlot } from '../../runtime/expressions/expression_slot.ts';
import { createInstanceEnv } from '../testing/create_instance_env.ts';
import { registerProbeExpression } from '../testing/probe_expression.ts';

describe('pipedExpression', () => {
  test('changed props re-run the transformation without re-creating or re-subscribing from', async () => {
    const { env, registry } = await createInstanceEnv(['@expr/_fn']);
    const log = await registerProbeExpression(registry);
    const instance = env.create('@expr/_fn');
    const from = { '@expr/probe': 'a' };
    const second = (value: unknown) => `${String(value)}2`;
    instance.next({ from, callback: (value: unknown) => `${String(value)}1` });
    const received: unknown[] = [];
    const subscription = instance.output$.subscribe((value) => received.push(value));
    instance.next({ from, callback: second });
    instance.next({ from: { '@expr/probe': 'b' }, callback: second });

    expect({ received, ...log }).toEqual({
      received: ['a1', 'a2', 'b2'],
      created: { a: 1 },
      subscribed: { a: 1, b: 1 },
    });
    subscription.unsubscribe();
    instance.dispose();
  });
});

/**
 * A piped type whose `from` and props both change in one input. `input(from, n)`
 * is the input with the `n`th props, and `values` are the two values of `from`.
 */
interface PipedCase {
  type: string;
  input: (from: AbstractExpression, n: number) => AbstractExpression;
  values: [unknown, unknown];
  /** The output for the first `from` value with the first props, and for the second with the second. */
  expected: [unknown, unknown];
}

const PIPED_CASES: PipedCase[] = [
  {
    type: '@expr/pick',
    input: (from, n) => ({ '@expr/pick': { from, keys: [`k${n}`] } }),
    values: [
      { k1: 'a1', k2: 'a2' },
      { k1: 'b1', k2: 'b2' },
    ],
    expected: [{ k1: 'a1' }, { k2: 'b2' }],
  },
  {
    type: '@expr/_fn',
    input: (from, n) => ({
      '@expr/_fn': { from, callback: (value: unknown) => `${String(value)}${n}` },
    }),
    values: ['a', 'b'],
    expected: ['a1', 'b2'],
  },
];

describe.each(PIPED_CASES)(
  '$type with a changed from and props',
  ({ type, input, values, expected }) => {
    async function setUp() {
      const { env, context } = await createInstanceEnv([
        type,
        '@expr/literal',
        '@expr/get_context',
      ]);
      const slot = new ExpressionSlot<unknown>(env);
      const received: unknown[] = [];
      return {
        context,
        slot,
        received,
        record: () => slot.output$.subscribe((value) => received.push(value)),
      };
    }

    test('delivers one value for a from that changes synchronously', async () => {
      const { slot, received, record } = await setUp();
      slot.set(input({ '@expr/literal': values[0] }, 1));
      const subscription = record();
      slot.set(input({ '@expr/literal': values[1] }, 2));

      expect({ received, evaluated: await slot.evaluate() }).toEqual({
        received: expected,
        evaluated: expected[1],
      });
      subscription.unsubscribe();
      slot.dispose();
    });

    test('keeps the previous value until a from that changes asynchronously emits', async () => {
      const { context, slot, received, record } = await setUp();
      const second$ = new Subject<unknown>();
      context.set('first', new BehaviorSubject<unknown>(values[0]));
      context.set('second', second$);
      slot.set(input({ '@expr/get_context': 'first' }, 1));
      const subscription = record();
      slot.set(input({ '@expr/get_context': 'second' }, 2));
      const pending = [...received];
      second$.next(values[1]);

      expect({ pending, received }).toEqual({ pending: [expected[0]], received: expected });
      subscription.unsubscribe();
      slot.dispose();
    });
  },
);
