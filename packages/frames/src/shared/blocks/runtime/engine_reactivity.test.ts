import { BehaviorSubject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import noop from 'lodash-es/noop.js';
import { createPreloadedEngine } from '../nodes/testing/create_preloaded_engine.ts';
import { renderAndSettle } from '../nodes/testing/create_test_engine.ts';
import { useState } from './hooks/use_state.ts';
import { useObservable } from './hooks/use_observable.ts';
import { useAsyncValue } from './hooks/use_async_value.ts';
import { useContext } from './hooks/use_context.ts';
import { useExpression$ } from './hooks/use_expression.ts';
import type { SnapshotNode } from './snapshot.ts';

describe('Engine reactivity', () => {
  test('re-renders on zone invalidation (useState setter)', async () => {
    let setter!: (v: number) => void;

    const engine = await createPreloadedEngine({
      '@block/counter': () => {
        const [count, setCount] = useState(0);
        setter = setCount;
        return { '@element/counter': { count } };
      },
    });
    let snapshot = await renderAndSettle(engine, { '@block/counter': {} });
    expect(snapshot.root!.props).toEqual({ count: 0 });

    setter(42);
    await engine.waitUntilSettled();
    snapshot = engine.buildSnapshot();
    expect(snapshot.root!.props).toEqual({ count: 42 });

    engine.dispose();
  });

  test('child reconciliation disposes removed children', async () => {
    let setter!: (v: boolean) => void;

    const engine = await createPreloadedEngine({
      '@block/parent': () => {
        const [showChild, setShowChild] = useState(true);
        setter = setShowChild;
        return {
          '@element/parent': {
            children: showChild ? [{ '@block/child': {} }] : [],
          },
        };
      },
      '@block/child': () => ({
        '@element/child': { present: true },
      }),
    });
    let snapshot = await renderAndSettle(engine, { '@block/parent': {} });
    expect((snapshot.root!.props!.children as SnapshotNode[]).length).toBe(1);

    setter(false);
    await engine.waitUntilSettled();
    snapshot = engine.buildSnapshot();
    expect(snapshot.root!.props!.children).toEqual([]);

    engine.dispose();
  });

  test('Node.mountRuntime / unmountRuntime on type change', async () => {
    const engine = await createPreloadedEngine({
      '@block/a': () => ({ '@element/a': { from: 'a' } }),
      '@block/b': () => ({ '@element/b': { from: 'b' } }),
    });

    let snapshot = await renderAndSettle(engine, { '@block/a': {} });
    expect(snapshot.root!.props).toEqual({ from: 'a' });

    snapshot = await renderAndSettle(engine, { '@block/b': {} });
    expect(snapshot.root!.props).toEqual({ from: 'b' });

    engine.dispose();
  });

  test('in-render useState setter does not cause extra render', async () => {
    let renderCount = 0;

    const engine = await createPreloadedEngine({
      '@block/eager-setter': () => {
        renderCount++;
        const [value, setValue] = useState(0);
        // Synchronous set during render — should NOT trigger a second render
        if (value === 0) {
          setValue(1);
        }
        return { '@element/eager-setter': { value } };
      },
    });
    await renderAndSettle(engine, { '@block/eager-setter': {} });

    // Hooks batching: synchronous setState during render is a no-op
    // for the current cycle. The reducer ran once and saw value=0.
    expect(renderCount).toBe(1);

    engine.dispose();
  });

  test('multiple rapid render() calls coalesce into single cycle', async () => {
    let renderCount = 0;

    const engine = await createPreloadedEngine({
      '@block/counter': (props) => {
        renderCount++;
        return { '@element/counter': { label: props['label'] } };
      },
    });

    // Call render() three times rapidly before the microtask fires
    engine.render({ '@block/counter': { label: 'first' } });
    engine.render({ '@block/counter': { label: 'second' } });
    engine.render({ '@block/counter': { label: 'third' } });

    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();

    // Only the last root should have been rendered, in a single cycle
    expect(renderCount).toBe(1);
    expect(snapshot.root!.props).toEqual({ label: 'third' });

    engine.dispose();
  });

  test('errored block disposes hook effects so subscriptions stop invalidating', async () => {
    const subject = new BehaviorSubject<number>(0);

    const engine = await createPreloadedEngine(
      {
        '@block/leaky': () => {
          const value = useAsyncValue(useObservable(subject));
          throw new Error(`boom-${value}`);
        },
      },
      noop,
    );

    let renderComplete = 0;
    const sub = engine.renderComplete$.subscribe(() => {
      renderComplete++;
    });

    engine.render({ '@block/leaky': {} });
    await engine.waitUntilSettled();

    expect(engine.buildSnapshot().errorCount).toBe(1);
    const renderCompleteAfterError = renderComplete;

    // Macrotask gaps so each emission gets its own render-scheduling window.
    subject.next(1);
    await new Promise<void>((r) => setTimeout(r, 0));
    subject.next(2);
    await new Promise<void>((r) => setTimeout(r, 0));
    subject.next(3);
    await new Promise<void>((r) => setTimeout(r, 50));

    expect(renderComplete).toBe(renderCompleteAfterError);

    sub.unsubscribe();
    subject.complete();
    engine.dispose();
  });
});

test('constant expressions and context reads do not schedule extra renders', async () => {
  const values: unknown[] = [];
  const source = new BehaviorSubject(1);
  const engine = await createPreloadedEngine({
    '@block/replay-probe': () => {
      const constant = useAsyncValue(useObservable(useExpression$('fixed')));
      const first = useAsyncValue(useContext<number>('probe'));
      const second = useAsyncValue(useContext<number>('probe'));
      values.push({ constant, first, second });
      return { '@element/probe': { constant, first, second } };
    },
  });
  engine.getRootContext().set('probe', source);
  try {
    await renderAndSettle(engine, { '@block/replay-probe': {} });
    source.next(2);
    await engine.waitUntilSettled();
    source.next(3);
    source.next(4);
    await engine.waitUntilSettled();
    expect(values).toEqual([
      { constant: 'fixed', first: 1, second: 1 },
      { constant: 'fixed', first: 2, second: 2 },
      { constant: 'fixed', first: 4, second: 4 },
    ]);
  } finally {
    engine.dispose();
    source.complete();
  }
});
