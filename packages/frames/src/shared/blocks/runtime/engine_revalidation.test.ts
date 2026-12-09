import { describe, expect, test } from 'vitest';
import { from, switchMap, type Observable } from 'rxjs';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { createPreloadedEngine } from '../nodes/testing/create_preloaded_engine.ts';
import { createTestEngine } from '../nodes/testing/create_test_engine.ts';
import {
  QueryTaskModeContext,
  type QueryTaskMode,
} from '../nodes/expressions/query/query_task_mode.ts';
import { executionTracking$, trackExecution } from '../nodes/expressions/query/track_execution.ts';
import type { ContextKeyLike } from './context/context_key.ts';
import { ExpressionInstance } from './expressions/expression_instance.ts';
import { constantSource } from './expressions/expression_source.ts';
import { Stages } from './expressions/stages.ts';
import { SwitchedOutput } from './expressions/switched_output.ts';
import { useAsyncValue } from './hooks/use_async_value.ts';
import { useCompiler } from './hooks/use_compiler.ts';
import { useObservable } from './hooks/use_observable.ts';
import { useReadableContext } from './hooks/use_readable_context.ts';
import type { AbstractElement } from './node.ts';
import { elementResult, type Reducer } from './reducer.ts';
import { useState } from './hooks/use_state.ts';
import { getCurrentHooks } from './hooks/hooks_context.ts';
import { BlockSuspendSignal } from './engine_errors.ts';
import type { BlockRuntimeZone } from './zone/zone.ts';

/**
 * Characterizes how the snapshot represents a *refetch* — a node that has
 * already resolved once and then re-enters suspension or error on a later
 * cycle (e.g. an observable-identity change re-pending the query).
 *
 * The hybrid stale-first renderer needs two things from such a refetch:
 *   1. the previous resolved props survive on the node (stale-while-revalidate)
 *   2. the `suspended` / `error` flag is surfaced so a loading / error overlay
 *      can be drawn over the stale content
 *
 * (1) is expected to hold today (the engine preserves the stale child subtree
 * across a suspend). (2) is the open question: the snapshot cache is keyed on
 * `node.state.version`, and `version` is NOT bumped when a node enters
 * suspension (handleSuspension), so a refetch-suspend can hit the cache and
 * return the previous *resolved* node — masking the flag.
 */
describe('Engine revalidation snapshot', () => {
  test('first-load suspend: no stale props, suspended flag set (baseline)', async () => {
    const engine = await createPreloadedEngine({
      '@block/revalidating': () => {
        throw new BlockSuspendSignal();
      },
    });

    engine.render({ '@block/revalidating': {} });
    await new Promise<void>((r) => setTimeout(r, 0));

    const snapshot = engine.buildSnapshot();
    expect(snapshot.root!.suspended).toBe(true);
    expect(snapshot.root!.props).toBeNull();

    engine.dispose();
  });

  test('refetch suspend: holds stale props AND surfaces the suspended flag', async () => {
    let callCount = 0;
    let triggerRerender!: () => void;

    const engine = await createPreloadedEngine({
      '@block/revalidating': () => {
        const [, setTick] = useState(0);
        if (!triggerRerender) {
          triggerRerender = () => setTick((prev) => prev + 1);
        }
        callCount++;
        if (callCount === 1) {
          return { '@element/revalidating': { value: 'first' } };
        }
        // Refetch re-pends (simulates useObservable returning pending() after
        // a source-identity change → useAsyncValue throws BlockSuspendSignal()).
        throw new BlockSuspendSignal();
      },
    });

    engine.render({ '@block/revalidating': {} });
    await engine.waitUntilSettled();

    const resolved = engine.buildSnapshot();
    expect(resolved.root!.props).toEqual({ value: 'first' });
    expect(resolved.root!.suspended).toBeUndefined();

    triggerRerender();
    await new Promise<void>((r) => setTimeout(r, 0));

    const refetching = engine.buildSnapshot();
    expect(callCount).toBe(2);
    // (1) stale-while-revalidate: prior props survive.
    expect(refetching.root!.props).toEqual({ value: 'first' });
    // (2) the flag is surfaced so the renderer can draw a loading overlay.
    expect(refetching.root!.suspended).toBe(true);

    engine.dispose();
  });

  test('refetch error: holds stale props AND surfaces the error', async () => {
    let callCount = 0;
    let triggerRerender!: () => void;

    const engine = await createPreloadedEngine(
      {
        '@block/revalidating': () => {
          const [, setTick] = useState(0);
          if (!triggerRerender) {
            triggerRerender = () => setTick((prev) => prev + 1);
          }
          callCount++;
          if (callCount === 1) {
            return { '@element/revalidating': { value: 'first' } };
          }
          throw new Error('refetch failed');
        },
      },
      () => {},
    );

    engine.render({ '@block/revalidating': {} });
    await engine.waitUntilSettled();

    const resolved = engine.buildSnapshot();
    expect(resolved.root!.props).toEqual({ value: 'first' });

    triggerRerender();
    await new Promise<void>((r) => setTimeout(r, 0));

    const errored = engine.buildSnapshot();
    expect(callCount).toBe(2);
    expect(errored.root!.error).toBeDefined();
    expect((errored.root!.error!.cause as Error).message).toBe('refetch failed');
    // Does the stale subtree survive an error the way it does a suspend?
    expect(errored.root!.props).toEqual({ value: 'first' });

    engine.dispose();
  });
});

/**
 * A *blocking* zone task is how `trackQueryInZone` marks an in-flight query.
 * Starting one re-suspends the owning block over its stale snapshot — even
 * when the re-execution flows through an already-subscribed stream and no
 * hook state changes — and the engine skips the reducer entirely until the
 * task completes.
 */
describe('Engine re-suspension on blocking zone tasks', () => {
  test('in-flight blocking task suspends over stale props without running the reducer', async () => {
    let callCount = 0;
    let zone!: BlockRuntimeZone;
    let setValue!: (value: string) => void;
    let value = 'first';

    const engine = await createPreloadedEngine({
      '@block/querying': () => {
        zone = getCurrentHooks().zone;
        const [current, set] = useState(value);
        setValue = (next) => {
          value = next;
          set(next);
        };
        callCount++;
        return { '@element/querying': { value: current } };
      },
    });

    engine.render({ '@block/querying': {} });
    await engine.waitUntilSettled();

    const resolved = engine.buildSnapshot();
    expect(resolved.root!.props).toEqual({ value: 'first' });
    expect(resolved.root!.suspended).toBeUndefined();
    expect(callCount).toBe(1);

    // A query re-executes through an already-subscribed stream: no hook
    // state changes, only a blocking zone task appears (trackQueryInZone).
    let completeQuery!: () => void;
    const query = zone.run(
      () =>
        new Promise<void>((resolve) => {
          completeQuery = resolve;
        }),
      { blocking: true },
    );

    await new Promise<void>((r) => setTimeout(r, 0));

    const refetching = engine.buildSnapshot();
    // Suspended over the stale snapshot, reducer not re-run, engine unsettled.
    expect(refetching.root!.suspended).toBe(true);
    expect(refetching.root!.props).toEqual({ value: 'first' });
    expect(refetching.settled).toBe(false);
    // The aggregate flag (the frame top-bar indicator) lights too.
    expect(refetching.loading).toBe(true);
    expect(callCount).toBe(1);

    // Interaction during the flight (a state write) stays deferred: the
    // short-circuit keeps the reducer skipped and the snapshot frozen.
    setValue('second');
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(engine.buildSnapshot().root!.props).toEqual({ value: 'first' });
    expect(callCount).toBe(1);

    // Task completion wakes the block: one fresh render with the new value.
    completeQuery();
    await query;
    await engine.waitUntilSettled();

    const fresh = engine.buildSnapshot();
    expect(fresh.root!.suspended).toBeUndefined();
    expect(fresh.root!.props).toEqual({ value: 'second' });
    expect(fresh.settled).toBe(true);
    expect(fresh.loading).toBe(false);
    expect(callCount).toBe(2);

    engine.dispose();
  });

  test('blocking task during the first cycle does not self-invalidate', async () => {
    // A first render subscribes its queries *inside* the reducer cycle
    // (effects run inline), where zone notifications are paused — the
    // block must resolve normally, not bounce through a suspension.
    let renderCount = 0;
    let completeQuery!: () => void;

    const engine = await createPreloadedEngine({
      '@block/first-load': () => {
        const zone = getCurrentHooks().zone;
        renderCount++;
        if (renderCount === 1) {
          void zone.run(
            () =>
              new Promise<void>((resolve) => {
                completeQuery = resolve;
              }),
            { blocking: true },
          );
        }
        return { '@element/first-load': { renderCount } };
      },
    });

    engine.render({ '@block/first-load': {} });
    await new Promise<void>((r) => setTimeout(r, 0));

    // The first cycle resolved (paused zone swallowed the task-add
    // invalidation), but the engine stays unsettled on the pending query.
    const initial = engine.buildSnapshot();
    expect(initial.root!.props).toEqual({ renderCount: 1 });
    expect(initial.settled).toBe(false);

    completeQuery();
    await engine.waitUntilSettled();
    expect(engine.buildSnapshot().settled).toBe(true);

    engine.dispose();
  });
});

/** The pending values of `@expr/delayed` instances, by input value. */
const delayed = new Map<string, (value: string) => void>();

/**
 * `@expr/delayed`: emits `value` once the test calls `delayed.get(value)`,
 * holding an execution tracked with `trackExecution` until then, as a query
 * does.
 */
class Delayed extends ExpressionInstance<{ value: string }, string> {
  readonly output$ = new SwitchedOutput<string>(this.env.owner);
  private readonly stages = new Stages(this.env);
  private value: string | null = null;

  next(input: { value: string }): void {
    if (input.value === this.value) {
      return;
    }
    this.value = input.value;
    const result = new Promise<string>((resolve) => delayed.set(input.value, resolve));
    this.output$.next(
      executionTracking$(this.env.context, this.stages).pipe(
        switchMap((tracking) =>
          trackExecution(this.env.executions, from(result), {
            tracking,
            node: this.env.telemetry,
            project: (value) => value,
          }),
        ),
      ),
    );
  }

  dispose(): void {
    this.stages.dispose();
    this.output$.complete();
  }
}

/** A compile overlay that marks executions `deferred`; one map, so the compile context stays the same. */
const DEFERRED_OVERLAY = new Map<ContextKeyLike, Observable<unknown>>([
  [QueryTaskModeContext, constantSource<QueryTaskMode>('deferred')],
]);

/**
 * `@block/shows`: renders its `label` with the value of its `value`
 * expression, compiled under `deferred` task mode when `deferred` is set.
 */
const showsReducer: Reducer<Record<string, unknown>> = {
  reduce(props) {
    const context = useReadableContext();
    const compilationContext = props['deferred'] ? DEFERRED_OVERLAY : context;
    const value = useAsyncValue(
      useObservable(useCompiler()('value', props['value'] as Expression, compilationContext)),
    );
    return elementResult({
      '@element/shows': { label: props['label'], value },
    } as unknown as AbstractElement);
  },
};

describe('Engine revalidation after a changed root input', () => {
  async function renderShows(deferred: boolean) {
    delayed.clear();
    const engine = await createTestEngine(
      { '@block/shows': showsReducer },
      { '@expr/delayed': Delayed },
    );
    const render = (label: string, value: string) =>
      engine.render({
        '@block/shows': { label, deferred, value: { '@expr/delayed': { value } } },
      } as unknown as AbstractBlock);
    const root = () => {
      const node = engine.buildSnapshot().root!;
      return { props: node.props, suspended: node.suspended ?? false };
    };
    render('one', 'a');
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    delayed.get('a')!('a');
    await engine.waitUntilSettled();
    return { engine, render, root };
  }

  test('keeps the previous render suspended until the new value lands', async () => {
    const { engine, render, root } = await renderShows(false);
    const first = root();

    // A re-read definition: new props, and a new input for the same instance.
    render('two', 'b');
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const revalidating = root();

    delayed.get('b')!('b');
    await engine.waitUntilSettled();

    expect({ first, revalidating, fresh: root() }).toEqual({
      first: { props: { label: 'one', value: 'a' }, suspended: false },
      revalidating: { props: { label: 'one', value: 'a' }, suspended: true },
      fresh: { props: { label: 'two', value: 'b' }, suspended: false },
    });
    engine.dispose();
  });

  test('renders the new props without suspending under deferred task mode', async () => {
    const { engine, render, root } = await renderShows(true);

    render('two', 'b');
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const deferred = root();

    delayed.get('b')!('b');
    await engine.waitUntilSettled();

    expect({ deferred, fresh: root() }).toEqual({
      deferred: { props: { label: 'two', value: 'a' }, suspended: false },
      fresh: { props: { label: 'two', value: 'b' }, suspended: false },
    });
    engine.dispose();
  });
});
