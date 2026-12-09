import { BehaviorSubject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { createInstanceEnv } from '../../nodes/testing/create_instance_env.ts';
import { evaluateBothWays } from '../../nodes/testing/evaluate_both_ways.ts';
import { mapExpression } from './map_expression.ts';

describe('mapExpression', () => {
  test('projects each value of its input and keeps one output across inputs', async () => {
    const { env, context } = await createInstanceEnv(['@expr/get_context']);
    context.set('n', new BehaviorSubject<unknown>(2));
    const Doubled = mapExpression((value: unknown) => Number(value) * 2);
    const instance = new Doubled(env);
    instance.next(3);
    const output$ = instance.output$;
    const received: number[] = [];
    output$.subscribe((value) => received.push(value));
    instance.next({ '@expr/get_context': 'n' });
    context.setBindingValue('n', 5);

    expect({ received, stable: output$ === instance.output$ }).toEqual({
      received: [6, 4, 10],
      stable: true,
    });
    instance.dispose();
  });

  test('evaluate() gives the first value or error of the stream', async () => {
    const { env, context } = await createInstanceEnv(['@expr/get_context']);
    context.set('n', new BehaviorSubject<unknown>(2));
    const Checked = mapExpression((value: unknown) => {
      if (typeof value !== 'number') {
        throw new TypeError('not a number');
      }
      return value * 2;
    });
    const read = (input: unknown) =>
      evaluateBothWays(() => {
        const instance = new Checked(env);
        instance.next(input);
        return { source: instance, dispose: () => instance.dispose() };
      });
    expect(await Promise.all([read({ '@expr/get_context': 'n' }), read('x')])).toEqual([
      { value: 4 },
      { error: new TypeError('not a number') },
    ]);
  });
});
