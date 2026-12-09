import { describe, expect, test } from 'vitest';
import { BehaviorSubject } from 'rxjs';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import ContextExpression from './context_compiler.ts';

describe('@expr/context', () => {
  test('publishes its extend to the expression it wraps', async () => {
    const engine = await createTestEngine();

    const snapshot = await renderAndSettle(engine, {
      '@block/text': {
        text: {
          '@expr/context': {
            extend: { greeting: { '@expr/literal': 'hello' } },
            expression: { '@expr/get_context': 'greeting' },
          },
        },
      },
    });

    expect(snapshot.root!.props).toMatchObject({ text: 'hello' });
    engine.dispose();
  });

  test('an entry can reference a sibling entry', async () => {
    // The same `extend` map means the same thing here as on `@block/context`:
    // entries resolve each other. A flat overlay gave neither, and the two
    // forms disagreed on byte-identical input.
    const engine = await createTestEngine();

    const snapshot = await renderAndSettle(engine, {
      '@block/text': {
        text: {
          '@expr/context': {
            extend: {
              a: { '@expr/literal': 'A' },
              b: { '@expr/handlebars': '{{a}}!' },
            },
            expression: { '@expr/get_context': 'b' },
          },
        },
      },
    });

    expect(snapshot.root!.props).toMatchObject({ text: 'A!' });
    engine.dispose();
  });

  test('an entry can eagerly reference a sibling declared after it', async () => {
    const engine = await createTestEngine();

    const snapshot = await renderAndSettle(engine, {
      '@block/text': {
        text: {
          '@expr/context': {
            extend: {
              b: { '@expr/get_context': 'a' },
              a: { '@expr/state': 5 },
            },
            expression: { '@expr/get_context': 'b' },
          },
        },
      },
    });

    expect(snapshot.root!.props).toMatchObject({ text: '5' });
    engine.dispose();
  });

  test("an entry's own key resolves from the enclosing scope", async () => {
    // Own-name reads mean "the outer value", not the slot the entry is about
    // to fill — the `EntryScope` rule, which a flat overlay also lacked.
    const engine = await createTestEngine();

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: { x: { '@expr/literal': 'outer' } },
        block: {
          '@block/text': {
            text: {
              '@expr/context': {
                extend: { x: { '@expr/handlebars': '{{x}}-inner' } },
                expression: { '@expr/get_context': 'x' },
              },
            },
          },
        },
      },
    });

    expect(snapshot.root!.props).toMatchObject({ text: 'outer-inner' });
    engine.dispose();
  });

  test('resolves against the context it was handed, not the node scope', async () => {
    // Inside a `@block/context`'s `extend`, the compiler is handed that block's
    // scope. Descending from the node's context instead would read the
    // enclosing one and miss the sibling entirely.
    const engine = await createTestEngine();

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          scoped: {
            '@expr/context': {
              extend: { doubled: { '@expr/handlebars': '{{base}}{{base}}' } },
              expression: { '@expr/get_context': 'doubled' },
            },
          },
          base: { '@expr/literal': 'ab' },
        },
        block: { '@block/text': { text: { '@expr/get_context': 'scoped' } } },
      },
    });

    expect(snapshot.root!.props).toMatchObject({ text: 'abab' });
    engine.dispose();
  });
});

describe('@expr/context operator', () => {
  test.each([false, true])('scopes operators with explicit source: %s', async (explicit) => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/text': {
        text: {
          '@expr/context': {
            extend: { value: { '@expr/literal': 'caller' } },
            expression: {
              '@expr/pipeline': [
                { '@expr/get_context': 'value' },
                {
                  '@expr/context': {
                    ...(explicit && { from: { '@expr/get_context': 'value' } }),
                    extend: { value: { '@expr/literal': 'child' } },
                    expression: { '@expr/pipeline': { steps: [] } },
                  },
                },
              ],
            },
          },
        },
      },
    });
    expect(snapshot.root!.props).toMatchObject({ text: 'caller' });
    engine.dispose();
  });

  test('preserves a standalone child expression in an operator position', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/text': {
        text: {
          '@expr/pipeline': [
            { '@expr/literal': 'input' },
            {
              '@expr/context': {
                extend: { value: { '@expr/literal': 'child' } },
                expression: { '@expr/get_context': 'value' },
              },
            },
          ],
        },
      },
    });
    expect(snapshot.root!.props).toMatchObject({ text: 'child' });
    engine.dispose();
  });
});

describe('@expr/context instance', () => {
  test('keeps unchanged entries and passes a wrapped binding through', async () => {
    const { env } = await createInstanceEnv([
      '@expr/context',
      '@expr/get_context',
      '@expr/literal',
      '@expr/state',
    ]);
    const instance = new ContextExpression(env);
    const counter = { '@expr/state': 1 };
    instance.next({
      extend: { counter, label: { '@expr/literal': 'a' } },
      expression: { '@expr/get_context': 'label' },
    });
    const received: unknown[] = [];
    const subscription = instance.output$.subscribe((value) => received.push(value));

    instance.next({
      extend: { counter, label: { '@expr/literal': 'b' } },
      expression: { '@expr/get_context': 'counter' },
    });
    const wrapped = new ContextExpression(env);
    wrapped.next({ extend: {}, expression: { '@expr/state': 7 } });

    expect({
      received,
      writable: wrapped.output$ instanceof BehaviorSubject,
    }).toEqual({ received: ['a', 'b', 1], writable: true });
    subscription.unsubscribe();
    instance.dispose();
    wrapped.dispose();
  });
});
