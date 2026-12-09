import { BehaviorSubject, switchAll } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { BlockRuntimeZone } from '../zone/zone.ts';
import { Context } from '../context/context.ts';
import { Hooks } from './hooks.ts';
import { useChildContext } from './use_child_context.ts';

function createTestHooks(context?: Context): { hooks: Hooks; zone: BlockRuntimeZone } {
  const zone = new BlockRuntimeZone({
    parent: null,
    onSettle: () => {},
    onInvalidate: () => {},
  });
  const ctx = context ?? new Context();
  const hooks = new Hooks({ id: 'test', zone, context: ctx });
  return { hooks, zone };
}

describe('useChildContext', () => {
  test('creates a child context', () => {
    const parent = new Context();
    parent.set('parentKey', new BehaviorSubject('value'));
    const { hooks } = createTestHooks(parent);

    let childCtx!: Context;
    hooks.cycle(() => {
      childCtx = useChildContext();
    });

    // Child can read parent values.
    expect(childCtx.has('parentKey')).toBe(true);

    // Child can declare its own values.
    childCtx.set('childKey', new BehaviorSubject(42));
    expect(childCtx.has('childKey')).toBe(true);
    expect(parent.has('childKey')).toBe(false);

    hooks.dispose();
  });

  test('returns the same Context instance across cycles', () => {
    const { hooks } = createTestHooks();

    let ctx1!: Context;
    let ctx2!: Context;

    hooks.cycle(() => {
      ctx1 = useChildContext();
    });

    hooks.cycle(() => {
      ctx2 = useChildContext();
    });

    expect(ctx1).toBe(ctx2);

    hooks.dispose();
  });

  test('child context is disposed when hooks dispose', () => {
    const parent = new Context();
    parent.set('parentKey', new BehaviorSubject('value'));
    const { hooks } = createTestHooks(parent);

    let childCtx!: Context;
    hooks.cycle(() => {
      childCtx = useChildContext();
    });

    childCtx.set('childKey', new BehaviorSubject(0));

    let completed = false;
    childCtx
      .get('childKey')
      .pipe(switchAll())
      .subscribe({
        complete: () => {
          completed = true;
        },
      });

    hooks.dispose();
    expect(completed).toBe(true);
  });

  test('child context stops emitting after disposal', () => {
    const parent = new Context();
    const { hooks } = createTestHooks(parent);

    let childCtx!: Context;
    hooks.cycle(() => {
      childCtx = useChildContext();
    });

    childCtx.set('val', new BehaviorSubject(1));

    const received: number[] = [];
    let completed = false;
    const sub = childCtx
      .get<number>('val')
      .pipe(switchAll())
      .subscribe({
        next: (v) => received.push(v),
        complete: () => {
          completed = true;
        },
      });

    childCtx.setBindingValue('val', 2);
    expect(received).toEqual([1, 2]);
    expect(completed).toBe(false);

    hooks.dispose();

    // After disposal, the subscription should be completed.
    expect(completed).toBe(true);
    expect(received).toEqual([1, 2]);

    sub.unsubscribe();
  });
});
