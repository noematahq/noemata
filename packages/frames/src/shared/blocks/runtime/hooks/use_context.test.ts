import { describe, expect, test } from 'vitest';
import { firstValueFrom, of, BehaviorSubject, Observable, Subject, defer, from } from 'rxjs';
import { Context } from '../context/context.ts';
import { createContextKey } from '../context/context_key.ts';
import { resolved } from '../async_value.ts';
import { createTestHooks } from './hooks_test_utils.ts';
import { useContext, useContext$ } from './use_context.ts';

describe('useContext', () => {
  test('returns current context value', () => {
    const ctx = new Context();
    ctx.set('count', new BehaviorSubject(42));
    const { hooks } = createTestHooks({ context: ctx });

    const value = hooks.cycle(() => {
      return useContext<number>('count');
    });

    expect(value).toEqual(resolved(42));
  });

  test('returns value via typed ContextKey', () => {
    const CountKey = createContextKey<number>('Count');
    const ctx = new Context();
    ctx.set(CountKey, new BehaviorSubject(99));
    const { hooks } = createTestHooks({ context: ctx });

    const value = hooks.cycle(() => {
      return useContext(CountKey);
    });

    expect(value).toEqual(resolved(99));
  });

  test('updates when context value changes', () => {
    const ctx = new Context();
    ctx.set('name', new BehaviorSubject('alice'));
    const { hooks } = createTestHooks({ context: ctx });

    const v1 = hooks.cycle(() => useContext<string>('name'));
    expect(v1).toEqual(resolved('alice'));

    ctx.setBindingValue('name', 'bob');

    const v2 = hooks.cycle(() => useContext<string>('name'));
    expect(v2).toEqual(resolved('bob'));
  });

  test('context value change triggers zone invalidation', () => {
    const ctx = new Context();
    ctx.set('x', new BehaviorSubject(0));
    const { hooks, onInvalidate } = createTestHooks({ context: ctx });

    hooks.cycle(() => {
      useContext<number>('x');
    });

    onInvalidate.mockClear();
    ctx.setBindingValue('x', 1);

    expect(onInvalidate).toHaveBeenCalled();
  });

  test('works with computed context values', () => {
    const ctx = new Context();
    ctx.set('data', of('hello'));
    const { hooks } = createTestHooks({ context: ctx });

    const value = hooks.cycle(() => useContext<string>('data'));
    expect(value).toEqual(resolved('hello'));
  });
});

describe('useContext$', () => {
  test('returns the raw Observable for a context value', async () => {
    const ctx = new Context();
    ctx.set('count', new BehaviorSubject(42));
    const { hooks } = createTestHooks({ context: ctx });

    const obs = hooks.cycle(() => useContext$<number>('count'));
    const value = await firstValueFrom(obs);
    expect(value).toBe(42);
  });

  test('returns Observable via typed ContextKey', async () => {
    const CountKey = createContextKey<number>('Count');
    const ctx = new Context();
    ctx.set(CountKey, new BehaviorSubject(99));
    const { hooks } = createTestHooks({ context: ctx });

    const obs = hooks.cycle(() => useContext$(CountKey));
    const value = await firstValueFrom(obs);
    expect(value).toBe(99);
  });
});

test('required context readers share the source and cancel on replacement and last unsubscribe', () => {
  const context = new Context();
  const events: string[] = [];
  const source = new Subject<number>();
  context.set(
    'value',
    new Observable<number>((subscriber) => {
      events.push('connect');
      const subscription = source.subscribe(subscriber);
      return () => {
        events.push('disconnect');
        subscription.unsubscribe();
      };
    }),
  );
  const { hooks } = createTestHooks({ context });
  const stream = hooks.cycle(() => useContext$<number>('value'));
  const a = stream.subscribe((value) => events.push(`a:${value}`));
  source.next(1);
  const b = stream.subscribe((value) => events.push(`b:${value}`));
  source.next(2);
  context.publish(
    'value',
    new Observable<number>((subscriber) => {
      events.push('replacement');
      subscriber.next(3);
      return () => {
        events.push('replacement disconnected');
      };
    }),
  );
  a.unsubscribe();
  expect(events.at(-1)).toBe('b:3');
  b.unsubscribe();
  hooks.dispose();
  expect(events).toEqual([
    'connect',
    'a:1',
    'b:1',
    'a:2',
    'b:2',
    'disconnect',
    'replacement',
    'a:3',
    'b:3',
    'replacement disconnected',
  ]);
});

test('required context shares overlapping reads and reconnects after the last reader leaves', async () => {
  const context = new Context();
  let connections = 0;
  context.set(
    'value',
    defer(() => {
      connections++;
      return from(Promise.resolve(7));
    }),
  );
  const { hooks } = createTestHooks({ context });
  try {
    const stream = hooks.cycle(() => useContext$<number>('value'));
    expect(await Promise.all([firstValueFrom(stream), firstValueFrom(stream)])).toEqual([7, 7]);
    expect(connections).toBe(1);
    expect(await firstValueFrom(stream)).toBe(7);
    expect(connections).toBe(2);
  } finally {
    hooks.dispose();
  }
});

test('required context propagates errors and retries the source on the next read', async () => {
  const context = new Context();
  const failure = new Error('source failed');
  let attempts = 0;
  context.set(
    'value',
    defer(() => {
      if (++attempts === 1) {
        throw failure;
      }
      return of(9);
    }),
  );
  const { hooks } = createTestHooks({ context });
  try {
    const stream = hooks.cycle(() => useContext$<number>('value'));
    await expect(firstValueFrom(stream)).rejects.toBe(failure);
    expect(await firstValueFrom(stream)).toBe(9);
    expect(attempts).toBe(2);
  } finally {
    hooks.dispose();
  }
});
