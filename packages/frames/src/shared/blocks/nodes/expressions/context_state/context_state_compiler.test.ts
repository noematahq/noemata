import { beforeEach, describe, expect, test } from 'vitest';
import { BehaviorSubject, Subject } from 'rxjs';
import type { AbstractElement } from '@noemata/frames/shared/blocks/runtime/node.ts';
import { ContextKeyNotFoundError } from '../../../runtime/context/context_errors.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import type { Reducer } from '../../../runtime/reducer.ts';
import { elementResult } from '../../../runtime/reducer.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { useOptionalContext$ } from '../../../runtime/hooks/use_context.ts';
import { useSubject$ } from '../../../runtime/hooks/use_subject.ts';
import { BlockSuspendSignal } from '../../../runtime/engine_errors.ts';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';
import ContextStateExpression from './context_state_compiler.ts';

/** Walk an error's `cause` chain looking for a `ContextKeyNotFoundError`. */
function hasContextKeyNotFound(error: unknown): boolean {
  let current: unknown = error;
  while (current) {
    if (ContextKeyNotFoundError.is(current)) {
      return true;
    }
    current = current instanceof Error ? current.cause : undefined;
  }
  return false;
}

const captured: { subject: Subject<unknown> | undefined } = { subject: undefined };

beforeEach(() => {
  captured.subject = undefined;
});

/**
 * Surfaces the write side of a context binding to the test, alongside the value
 * it currently holds — a compiled `@expr/context_state` that lost its setter is
 * indistinguishable from one that kept it by value alone.
 */
function subjectProbeReducer(key: string): Reducer {
  return {
    reduce(): ReturnType<Reducer['reduce']> {
      captured.subject = useSubject$<unknown>(key);
      const value = useObservable(useOptionalContext$<unknown>(key));
      return elementResult({
        '@element/test': { value: value.state === 'resolved' ? value.value : null },
      } as unknown as AbstractElement);
    },
  };
}

describe('@expr/context_state', () => {
  test('binds to a context state slot declared in an ancestor', async () => {
    const engine = await createTestEngine();

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          counter: { '@expr/state': 42 },
        },
        block: {
          '@block/context': {
            extend: {
              value: { '@expr/context_state': { key: 'counter' } },
            },
            block: {
              '@block/text': { text: { '@expr/handlebars': '{{value}}' } },
            },
          },
        },
      },
    });

    expect(snapshot.root?.props).toMatchObject({ text: '42' });

    engine.dispose();
  });

  test('accepts the string shorthand as the context key', async () => {
    const engine = await createTestEngine();

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          counter: { '@expr/state': 42 },
        },
        block: {
          '@block/context': {
            extend: {
              // Shorthand: the string is the context key.
              value: { '@expr/context_state': 'counter' },
            },
            block: {
              '@block/text': { text: { '@expr/handlebars': '{{value}}' } },
            },
          },
        },
      },
    });

    expect(snapshot.root?.props).toMatchObject({ text: '42' });

    engine.dispose();
  });

  test('reactively reflects writes to the slot (identity preserved)', async () => {
    const engine = await createTestEngine();

    await renderAndSettle(engine, {
      '@block/context': {
        id: 'outer',
        extend: {
          name: { '@expr/state': 'Alice' },
        },
        block: {
          '@block/context': {
            extend: {
              resolved: { '@expr/context_state': { key: 'name' } },
            },
            block: {
              '@block/text': { text: { '@expr/handlebars': '{{resolved}}' } },
            },
          },
        },
      },
    });

    engine.getContextById('outer').setBindingValue('name', 'Bob');
    await engine.waitUntilSettled();

    const snapshot = engine.buildSnapshot();
    expect(snapshot.root?.props).toMatchObject({ text: 'Bob' });

    engine.dispose();
  });

  test('stays writable when the slot it mirrors is a later sibling', async () => {
    const engine = await createTestEngine({ '@block/probe': subjectProbeReducer('mirror') });

    // `mirror` is authored BEFORE the slot it binds to, so `page` is declared
    // but not yet published while `mirror` compiles.
    await renderAndSettle(engine, {
      '@block/context': {
        id: 'outer',
        extend: {
          mirror: { '@expr/context_state': 'page' },
          page: { '@expr/state': { defaults: 0 } },
        },
        block: { '@block/probe': {} },
      },
    });

    expect(captured.subject).toBeInstanceOf(Subject);

    // Writing through the mirror must reach the slot it mirrors — identity
    // preserved, not a read-only copy.
    captured.subject!.next(7);
    await engine.waitUntilSettled();

    expect(engine.buildSnapshot().root?.props).toMatchObject({ value: 7 });

    engine.dispose();
  });

  test('throws ContextKeyNotFound for an undeclared key', async () => {
    const errors: unknown[] = [];
    const engine = await createTestEngine(undefined, undefined, (err) => errors.push(err));

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          value: { '@expr/context_state': { key: 'missing' } },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{value}}' } },
        },
      },
    });

    expect(errors.some(hasContextKeyNotFound)).toBe(true);

    engine.dispose();
  });
});

describe('@expr/context_state instance', () => {
  test('suspends until the slot is published, then follows a rebind of the slot', async () => {
    const { env, context } = await createInstanceEnv([]);
    context.declare(['page']);
    const instance = new ContextStateExpression(env);

    let signal: unknown = null;
    try {
      instance.next('page');
    } catch (error) {
      signal = error;
    }
    let retries = 0;
    if (BlockSuspendSignal.is(signal)) {
      signal.retry$?.subscribe(() => retries++);
    }
    const retriesBeforePublish = retries;

    const first = new BehaviorSubject<unknown>(1);
    context.publish('page', first);
    const retriesAfterPublish = retries;
    instance.next('page');
    const bound = instance.output$;

    const second = new BehaviorSubject<unknown>(2);
    context.publish('page', second);
    instance.next('page');

    expect({
      suspended: BlockSuspendSignal.is(signal) && signal.promise === null,
      retries: [retriesBeforePublish, retriesAfterPublish],
      bound: bound === first,
      rebound: instance.output$ === second,
    }).toEqual({ suspended: true, retries: [0, 1], bound: true, rebound: true });
    instance.dispose();
  });
});
