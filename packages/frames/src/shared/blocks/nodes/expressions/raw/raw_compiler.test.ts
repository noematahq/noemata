import { BehaviorSubject, of } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { ExpressionSlot } from '../../../runtime/expressions/expression_slot.ts';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';
import {
  buildUnwrappedSnapshot,
  createTestEngine,
  renderUnwrappedAndSettle,
} from '../../testing/create_test_engine.ts';

describe('@expr/raw', () => {
  test('passes a BehaviorSubject through as a writable binding', async () => {
    const subject$ = new BehaviorSubject<string>('initial');
    const engine = await createTestEngine();
    let snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        extend: {
          value: { '@expr/raw': subject$ },
        },
        '@block/checkbox': {
          title: 'Toggle',
          checked: { '@expr/context_state': 'value' },
        },
      },
    });

    // BehaviorSubject value is readable via the binding
    expect(snapshot.root!.props!.checked).toBe('initial');

    // Writing to the subject updates the downstream consumer
    subject$.next('updated');
    await engine.waitUntilSettled();
    snapshot = buildUnwrappedSnapshot(engine);

    expect(snapshot.root!.props!.checked).toBe('updated');
    engine.dispose();
  });

  test('passes a plain Observable through as a computed value', async () => {
    const value$ = of(42);
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        extend: {
          answer: { '@expr/raw': value$ },
        },
        '@block/text': { text: { '@expr/handlebars': '{{answer}}' } },
      },
    });

    expect(snapshot.root!.props!.text).toBe('42');
    engine.dispose();
  });
});

describe('@expr/raw instance', () => {
  test('exposes the latest input by identity and leaves it open on disposal', async () => {
    const { env } = await createInstanceEnv(['@expr/raw']);
    const instance = env.create('@expr/raw');
    const first$ = new BehaviorSubject('first');
    const second$ = new BehaviorSubject('second');
    const name = (output: unknown) =>
      output === first$ ? 'first$' : output === second$ ? 'second$' : 'other';
    instance.next(first$);
    const outputs = [name(instance.output$)];
    instance.next(second$);
    outputs.push(name(instance.output$));
    instance.dispose();

    expect({ outputs, open: !first$.closed && !second$.closed }).toEqual({
      outputs: ['first$', 'second$'],
      open: true,
    });
  });

  test('a slot follows changed input after the expression type loads', async () => {
    const { env } = await createInstanceEnv([]);
    const slot = new ExpressionSlot<string>(env);
    const first$ = new BehaviorSubject('first');
    const second$ = new BehaviorSubject('second');
    const received: string[] = [];
    const subscription = slot.output$.subscribe((value) => received.push(value));
    slot.set({ '@expr/raw': first$ });
    await env.registry.get('@expr/raw');
    await Promise.resolve();
    slot.set({ '@expr/raw': second$ });
    first$.next('first again');

    expect(received).toEqual(['first', 'second']);
    subscription.unsubscribe();
    slot.dispose();
  });
});
