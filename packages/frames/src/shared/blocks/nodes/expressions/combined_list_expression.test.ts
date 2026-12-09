import { describe, expect, test } from 'vitest';
import { createInstanceEnv } from '../testing/create_instance_env.ts';
import { registerProbeExpression } from '../testing/probe_expression.ts';

describe('combinedListExpression', () => {
  test('a changed item does not re-create or re-subscribe its siblings', async () => {
    const { env, registry } = await createInstanceEnv(['@expr/concat']);
    const log = await registerProbeExpression(registry);
    const instance = env.create('@expr/concat');
    const first = { '@expr/probe': 'a' };
    instance.next([first, { '@expr/probe': 'b' }]);
    const received: unknown[] = [];
    const subscription = instance.output$.subscribe((value) => received.push(value));
    const output$ = instance.output$;
    instance.next([first, { '@expr/probe': 'c' }]);

    expect({ received, ...log, stable: output$ === instance.output$ }).toEqual({
      received: [
        ['a', 'b'],
        ['a', 'c'],
      ],
      created: { a: 1, b: 1, c: 1 },
      subscribed: { a: 1, b: 1, c: 1 },
      stable: true,
    });
    subscription.unsubscribe();
    instance.dispose();
  });
});
