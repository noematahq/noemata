import { describe, expect, test } from 'vitest';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { evaluateSlotBothWays } from '../../testing/evaluate_both_ways.ts';

describe('@expr/literal', () => {
  test('renders a string literal', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/text': { text: { '@expr/literal': 'hello' } },
    });
    expect(snapshot.root!.props).toMatchObject({ text: 'hello' });
    engine.dispose();
  });

  test('renders a numeric literal', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/text': { text: { '@expr/literal': 42 } },
    });
    expect(snapshot.root!.props).toMatchObject({ text: '42' });
    engine.dispose();
  });
});

describe('@expr/literal evaluation', () => {
  test('evaluate() gives the first value of the stream', async () => {
    const { env } = await createInstanceEnv(['@expr/literal']);
    expect(await evaluateSlotBothWays(env, { '@expr/literal': { '@expr/raw': 1 } })).toEqual({
      value: { '@expr/raw': 1 },
    });
  });
});
