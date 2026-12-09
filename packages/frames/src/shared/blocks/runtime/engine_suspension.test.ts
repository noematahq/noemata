import { describe, expect, test } from 'vitest';
import noop from 'lodash-es/noop.js';
import { map, timer } from 'rxjs';
import { BLOCK_CONTEXT } from '@noemata/frames/shared/blocks/runtime/node.ts';
import { createPreloadedEngine } from '../nodes/testing/create_preloaded_engine.ts';
import { createMockFrameRuntime } from '../nodes/testing/create_mock_db_runtime.ts';
import { createSeededEngine } from '../nodes/testing/seed_root_frame_runtime.ts';
import { Registry } from './registry.ts';
import { useAsyncValue } from './hooks/use_async_value.ts';
import { useMemo } from './hooks/use_memo.ts';
import { useObservable } from './hooks/use_observable.ts';
import { useState } from './hooks/use_state.ts';
import { elementResult } from './reducer.ts';
import type { Reducer } from './reducer.ts';
import { BlockSuspendSignal } from './engine_errors.ts';

describe('Engine suspension', () => {
  test('suspension on lazy-loaded reducer', async () => {
    const registry = new Registry<Reducer>();
    const reducer: Reducer = { reduce: () => elementResult({ '@element/lazy': { loaded: true } }) };

    // Register @block/context eagerly — needed for root wrapper.
    const contextReducer = (await import('../nodes/blocks/context/context_reducer.ts')).default;
    registry.register(BLOCK_CONTEXT, async () => () => contextReducer);
    await registry.get(BLOCK_CONTEXT);

    let resolveLoader!: () => void;
    const loadPromise = new Promise<void>((resolve) => {
      resolveLoader = resolve;
    });

    registry.register('@block/lazy', () => loadPromise.then(() => () => reducer));

    const engine = createSeededEngine(createMockFrameRuntime(), {
      reducer: registry,
      compiler: new Registry(),
    });

    engine.render({ '@block/lazy': {} });

    await new Promise<void>((r) => queueMicrotask(r));
    const suspendedSnapshot = engine.buildSnapshot();
    expect(suspendedSnapshot.root!.suspended).toBe(true);
    expect(suspendedSnapshot.loading).toBe(true);

    resolveLoader();
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();

    expect(snapshot.root!.suspended).toBeUndefined();
    expect(snapshot.root!.props).toEqual({ loaded: true });
    expect(snapshot.loading).toBe(false);

    engine.dispose();
  });

  test('suspension from reducer (BlockSuspendSignal)', async () => {
    let resolveSuspend!: () => void;
    const suspendPromise = new Promise<void>((resolve) => {
      resolveSuspend = resolve;
    });

    let callCount = 0;
    const engine = await createPreloadedEngine({
      '@block/suspending': () => {
        callCount++;
        if (callCount === 1) {
          throw new BlockSuspendSignal(suspendPromise);
        }
        return { '@element/suspending': { ready: true } };
      },
    });
    engine.render({ '@block/suspending': {} });

    await new Promise<void>((r) => queueMicrotask(r));
    expect(engine.buildSnapshot().root!.suspended).toBe(true);

    resolveSuspend();
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();

    expect(snapshot.root!.suspended).toBeUndefined();
    expect(snapshot.root!.props).toEqual({ ready: true });

    engine.dispose();
  });

  test('waitUntilSettled resolves after lazy-loaded reducer settles', async () => {
    const registry = new Registry<Reducer>();
    const reducer: Reducer = { reduce: () => elementResult({ '@element/lazy': { ok: true } }) };

    // Register @block/context eagerly — needed for root wrapper.
    const contextReducer = (await import('../nodes/blocks/context/context_reducer.ts')).default;
    registry.register(BLOCK_CONTEXT, async () => () => contextReducer);
    await registry.get(BLOCK_CONTEXT);

    // Register a lazily loaded block (resolves via setTimeout, not pre-loaded).
    registry.register('@block/lazy', async () => () => reducer);

    const engine = createSeededEngine(createMockFrameRuntime(), {
      reducer: registry,
      compiler: new Registry(),
    });

    // Render and immediately wait — the engine must settle even though
    // @block/lazy is not pre-loaded. Previously this would hang when the
    // settle loop used queueMicrotask() instead of setTimeout(), because
    // microtasks starved the suspension promise.
    engine.render({ '@block/lazy': {} });
    await engine.waitUntilSettled();

    const snapshot = engine.buildSnapshot();
    expect(snapshot.root!.props).toEqual({ ok: true });
    expect(snapshot.settled).toBe(true);

    engine.dispose();
  });

  test('suspension promise rejection becomes a node error', async () => {
    let callCount = 0;
    const engine = await createPreloadedEngine(
      {
        '@block/fail-suspend': () => {
          callCount++;
          if (callCount === 1) {
            throw new BlockSuspendSignal(Promise.reject(new Error('load failed')));
          }
          return { '@element/fail-suspend': { recovered: true } };
        },
      },
      noop,
    );
    engine.render({ '@block/fail-suspend': {} });

    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();

    expect(snapshot.errorCount).toBe(1);
    expect((snapshot.root!.error!.cause as Error).message).toBe('load failed');

    engine.dispose();
  });

  test('never-settling BlockSuspendSignal does not keep scheduling renders', async () => {
    // If a block suspends with a promise that never settles, the engine
    // should suspend once and then quiesce — not keep scheduling new
    // render cycles in a loop.
    const neverSettling = new Promise<void>(() => {});

    const engine = await createPreloadedEngine({
      '@block/forever-suspended': () => {
        throw new BlockSuspendSignal(neverSettling);
      },
    });

    let renderCount = 0;
    const sub = engine.renderComplete$.subscribe(() => {
      renderCount++;
    });

    engine.render({ '@block/forever-suspended': {} });

    // Let any scheduled microtasks / timers run.
    await new Promise<void>((r) => setTimeout(r, 50));
    const countAfterFirstWait = renderCount;

    await new Promise<void>((r) => setTimeout(r, 50));
    const countAfterSecondWait = renderCount;

    // The engine is "unsettled" (the suspension task is still pending),
    // but no new renders should be scheduled while nothing invalidates.
    expect(engine.buildSnapshot().root!.suspended).toBe(true);
    expect(countAfterFirstWait).toBeLessThanOrEqual(2);
    expect(countAfterSecondWait).toBe(countAfterFirstWait);

    sub.unsubscribe();
    engine.dispose();
  });

  test('a promise-less suspension keeps the engine unsettled until its value lands', async () => {
    // `useAsyncValue` over a pending `useObservable` throws a signal carrying no
    // promise, so no zone task gates settle. Without suspension in the settle
    // condition, `waitUntilSettled` returned before the first emission and the
    // node was snapshotted with no value at all — while reporting settled.
    const engine = await createPreloadedEngine({
      '@block/async': () => {
        const value$ = useMemo(() => timer(0).pipe(map(() => 42)), []);
        return { '@element/async': { value: useAsyncValue(useObservable(value$)) } };
      },
    });

    engine.render({ '@block/async': {} });
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();

    expect({ settled: snapshot.settled, props: snapshot.root!.props }).toEqual({
      settled: true,
      props: { value: 42 },
    });

    engine.dispose();
  });

  test('a suspended node reads as unsettled, not merely loading', async () => {
    const engine = await createPreloadedEngine({
      '@block/forever': () => {
        throw new BlockSuspendSignal();
      },
    });

    engine.render({ '@block/forever': {} });
    await new Promise<void>((r) => setTimeout(r, 0));
    const snapshot = engine.buildSnapshot();

    expect({ settled: snapshot.settled, loading: snapshot.loading }).toEqual({
      settled: false,
      loading: true,
    });

    engine.dispose();
  });

  test('consecutive suspensions from different sources resolve correctly', async () => {
    // Regression: when a node first suspends with promise=null (zone-based
    // wake-up, e.g. from useAsyncValue), then re-renders and hits a SECOND
    // suspension with a promise (e.g. lazy-loaded expression compiler),
    // the engine must register the new promise wake-up. Previously the
    // handleSuspension guard (`if (suspended) return`) prevented this,
    // permanently stalling the node.

    let resolveSecond!: () => void;
    const secondPromise = new Promise<void>((r) => {
      resolveSecond = r;
    });

    let callCount = 0;
    let triggerRerender!: () => void;

    const engine = await createPreloadedEngine({
      '@block/multi-suspend': () => {
        // useState to simulate zone invalidation from useObservable
        const [, setTick] = useState(0);
        if (!triggerRerender) {
          triggerRerender = () => setTick((prev) => prev + 1);
        }

        callCount++;
        if (callCount === 1) {
          // First suspension: null promise (zone-based wake-up).
          // Simulates useObservable(from(promise)) where promise is pending.
          throw new BlockSuspendSignal(null);
        }
        if (callCount === 2) {
          // Second suspension: with a promise (lazy-loaded resource).
          // Simulates a lazy-loaded expression compiler.
          throw new BlockSuspendSignal(secondPromise);
        }
        return { '@element/multi-suspend': { ready: true } };
      },
    });

    engine.render({ '@block/multi-suspend': {} });
    await new Promise<void>((r) => queueMicrotask(r));

    // After first render: suspended with null promise
    expect(engine.buildSnapshot().root!.suspended).toBe(true);
    expect(callCount).toBe(1);

    // Simulate zone invalidation (e.g. useObservable's setState fires
    // when the async promise resolves). This marks the node dirty and
    // triggers a re-render.
    triggerRerender();
    // Let the scheduled microtask fire the re-render.
    await new Promise<void>((r) => setTimeout(r, 0));

    // After second render: suspended with promise
    expect(engine.buildSnapshot().root!.suspended).toBe(true);
    expect(callCount).toBe(2);

    // Resolve the second promise — engine should wake up and render
    resolveSecond();
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();

    expect(callCount).toBe(3);
    expect(snapshot.root!.suspended).toBeUndefined();
    expect(snapshot.root!.props).toEqual({ ready: true });

    engine.dispose();
  });
});
