import { BehaviorSubject, of, switchMap, throwError } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { createPreloadedEngine } from '../nodes/testing/create_preloaded_engine.ts';
import { abortableShareReplay } from '../util/abortable_share_replay.ts';
import type { Engine } from './engine.ts';
import { BlockSuspendSignal } from './engine_errors.ts';
import {
  FILTER_CONTEXT_KEY,
  createFilterAPI,
  filterFromSQL,
  filterSQL,
  useFilterContext,
} from './filter_context.ts';
import { useAsyncValue } from './hooks/use_async_value.ts';
import { useContext } from './hooks/use_context.ts';
import { useEffect } from './hooks/use_effect.ts';
import { useMemo } from './hooks/use_memo.ts';
import { useObservable } from './hooks/use_observable.ts';

/** Let a retry run to completion (remount + settle). */
async function settleRetries(engine: Engine): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await engine.waitUntilSettled();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  await engine.waitUntilSettled();
}

/**
 * An error is not absorbing state: a node holding one is remounted when an
 * input it could have failed on changes. Props changing is detected inline; an
 * ambient input (timerange, filters) arrives as `resetErroredNodes()` from
 * whoever publishes it, because a failed block's own streams died with the
 * error and cannot tell it anything changed.
 */
describe('Engine error recovery', () => {
  test('resetErroredNodes remounts an errored node', async () => {
    const column$ = new BehaviorSubject('bad_column');
    const engine = await createPreloadedEngine({
      '@block/reader': () => {
        const column = useAsyncValue(useContext<string>('column'));
        if (column === 'bad_column') {
          throw new Error(`Unknown identifier ${column}`);
        }
        return { '@element/reader': { column } };
      },
    });
    engine.getRootContext().set('column', column$);

    engine.render({ '@block/reader': {} });
    await engine.waitUntilSettled();
    expect(engine.buildSnapshot().root!.error?.message).toBe('Unknown identifier bad_column');

    column$.next('good_column');
    engine.resetErroredNodes();
    await settleRetries(engine);

    const snapshot = engine.buildSnapshot();
    expect(snapshot.root!.error).toBeUndefined();
    expect(snapshot.root!.props).toEqual({ column: 'good_column' });
    // Recovery must also retire the error bookkeeping, or the frame keeps
    // reporting a failure it no longer has.
    expect(snapshot.errorCount).toBe(0);

    engine.dispose();
  });

  test('the remount is a full remount — hook state does not survive', async () => {
    let mounts = 0;
    const engine = await createPreloadedEngine({
      '@block/counter': () => {
        const marker = useMemo(() => ++mounts, []);
        if (marker === 1) {
          throw new Error('first mount fails');
        }
        return { '@element/counter': { marker } };
      },
    });

    engine.render({ '@block/counter': {} });
    await engine.waitUntilSettled();
    expect(engine.buildSnapshot().root!.error).toBeDefined();

    engine.resetErroredNodes();
    await settleRetries(engine);

    // A resumed node would replay the memoized 1 and fail forever.
    expect(engine.buildSnapshot().root!.props).toEqual({ marker: 2 });

    engine.dispose();
  });

  test('leaves a node alone when nothing asks for a retry', async () => {
    let renders = 0;
    const engine = await createPreloadedEngine({
      '@block/reader': () => {
        renders++;
        throw new Error('always broken');
      },
    });

    engine.render({ '@block/reader': {} });
    await settleRetries(engine);

    expect(renders).toBe(1);
    expect(engine.buildSnapshot().errorCount).toBe(1);

    engine.dispose();
  });

  test('a suspension settling after a remount does not error the new instance', async () => {
    // `zone.dispose()` aborts the controller but cannot stop an `await` already
    // in flight, so a remount leaves the old instance's suspension task running.
    // Recording its rejection would credit the error to a node id the fresh,
    // healthy instance now owns — an errorCount with no errored node behind it.
    //
    // A pending suspension holds a zone task, so the engine never settles while
    // one is outstanding: this drives it on plain ticks rather than `settle`.
    const tick = async (): Promise<void> => {
      for (let i = 0; i < 4; i++) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    };
    let rejectSuspension!: (error: Error) => void;
    const suspension = new Promise<void>((_, reject) => {
      rejectSuspension = reject;
    });
    const phase$ = new BehaviorSubject<'suspend' | 'error' | 'ok'>('suspend');

    const engine = await createPreloadedEngine({
      '@block/late_suspender': () => {
        const phase = useAsyncValue(useContext<'suspend' | 'error' | 'ok'>('phase'));
        if (phase === 'suspend') {
          throw new BlockSuspendSignal(suspension);
        }
        if (phase === 'error') {
          throw new Error('failed while the suspension was still in flight');
        }
        return { '@element/late_suspender': { recovered: true } };
      },
    });
    engine.getRootContext().set('phase', phase$);

    engine.render({ '@block/late_suspender': {} });
    await tick();

    // Error while that suspension task is still pending — the reducer re-runs
    // because the phase changed, and its own wake-up promise is non-blocking.
    phase$.next('error');
    await tick();
    expect(engine.buildSnapshot().errorCount).toBe(1);

    phase$.next('ok');
    engine.resetErroredNodes();
    await tick();
    expect(engine.buildSnapshot().root!.props).toEqual({ recovered: true });

    // The stale suspension now fails, against an instance that no longer exists.
    rejectSuspension(new Error('stale suspension'));
    await tick();

    const snapshot = engine.buildSnapshot();
    expect(snapshot.root!.error).toBeUndefined();
    expect(snapshot.errorCount).toBe(0);

    engine.dispose();
  });

  test('is a no-op when no node is errored', async () => {
    // The common path: every filter and timerange change calls this on a
    // healthy frame. Scheduling a render there would re-resolve the root
    // `@block/context` (its props are rebuilt each pass) on every change —
    // the block re-cycle the query pipeline deliberately avoids.
    let renders = 0;
    const engine = await createPreloadedEngine({
      '@block/fine': () => {
        renders++;
        return { '@element/fine': {} };
      },
    });

    engine.render({ '@block/fine': {} });
    await settleRetries(engine);
    const afterFirstRender = renders;

    engine.resetErroredNodes();
    expect(engine.buildSnapshot().settled).toBe(true);
    await settleRetries(engine);

    expect(renders).toBe(afterFirstRender);

    engine.dispose();
  });

  test('an in-cycle publish cannot arm a retry', async () => {
    // A remounted subtree re-publishes what it reads — a `@block/search`
    // re-registering its filter as it mounts. Those writes land inside the
    // render pass, where nothing user-driven can reach, so they must not count
    // as an input change: here the publisher renders after an already-errored
    // sibling, which without the guard is remounted for a write of its own
    // frame's making.
    let brokenMounts = 0;
    // The publisher needs the engine its own reducer is running under, which
    // only exists once the registry is built.
    const engineRef: { current?: Engine } = {};
    const engine = await createPreloadedEngine({
      '@block/pair': () => ({
        '@element/pair': {
          children: [{ '@block/broken': {} }, { '@block/publisher': {} }],
        },
      }),
      '@block/broken': () => {
        brokenMounts++;
        throw new Error('always broken');
      },
      '@block/publisher': () => {
        engineRef.current?.resetErroredNodes();
        return { '@element/publisher': {} };
      },
    });
    engineRef.current = engine;

    engine.render({ '@block/pair': {} });
    await settleRetries(engine);

    expect(brokenMounts).toBe(1);

    engine.dispose();
  });

  test('a remount that re-publishes its own input does not loop', async () => {
    // The tightest retry loop we can build: a block that registers a filter for
    // as long as it is mounted (`@block/search`, `@block/field_filter`) and also
    // fails, so every remount re-publishes the very input a retry watches.
    // It recovers exactly once rather than spinning.
    const api = createFilterAPI({});
    let mounts = 0;
    const engine = await createPreloadedEngine({
      '@block/registrar': () => {
        const mount = ++mounts;
        const filterAPI = useAsyncValue(useFilterContext());
        useEffect(() => {
          if (!filterAPI) {
            return;
          }
          const handle = filterAPI.add(filterFromSQL(`mount = ${mount}`));
          return () => filterAPI.remove(handle);
        }, [filterAPI]);
        throw new Error('always broken');
      },
    });

    engine.render({
      '@block/context': {
        extend: { [FILTER_CONTEXT_KEY]: { '@expr/literal': api } },
        block: { '@block/registrar': {} },
      },
    } as never);
    await settleRetries(engine);
    const afterFirstError = mounts;

    engine.resetErroredNodes();
    await settleRetries(engine);

    // Exactly one retry: the remount's own re-registration is capped.
    expect(mounts).toBe(afterFirstError + 1);

    engine.dispose();
  });

  test('remounts an errored child when its props change', async () => {
    const value$ = new BehaviorSubject(1);
    const engine = await createPreloadedEngine({
      '@block/parent': () => {
        const value = useAsyncValue(useContext<number>('value'));
        return { '@element/parent': { children: [{ '@block/child': { value } }] } };
      },
      '@block/child': (props) => {
        if (props['value'] === 1) {
          throw new Error('child cannot render value 1');
        }
        return { '@element/child': { value: props['value'] } };
      },
    });
    engine.getRootContext().set('value', value$);

    engine.render({ '@block/parent': {} });
    await engine.waitUntilSettled();
    const errored = engine.buildSnapshot();
    expect((errored.root!.props!.children as { error?: unknown }[])[0]!.error).toBeDefined();

    // No `resetErroredNodes()` — a props change is an input change the engine
    // can see for itself.
    value$.next(2);
    await settleRetries(engine);

    const recovered = engine.buildSnapshot();
    const child = (recovered.root!.props!.children as { error?: unknown; props?: unknown }[])[0]!;
    expect(child.error).toBeUndefined();
    expect(child.props).toEqual({ value: 2 });
    expect(recovered.errorCount).toBe(0);

    engine.dispose();
  });

  test('recovers when the timerange changes', async () => {
    const engine = await createPreloadedEngine({
      '@block/window_reader': () => {
        const timerange = useAsyncValue(useContext<{ start: number }>('_timerange'));
        if (timerange.start === 0) {
          throw new Error('window starts before any data');
        }
        return { '@element/window_reader': { start: timerange.start } };
      },
    });

    engine.render({
      '@block/context': {
        id: 'scope',
        extend: { _timerange: { '@expr/state': { defaults: { start: 0, end: 1 } } } },
        block: { '@block/window_reader': {} },
      },
    } as never);
    await engine.waitUntilSettled();
    expect(engine.buildSnapshot().errorCount).toBe(1);

    // Whoever moves the window — the picker, a crosshair brush commit, URL
    // state, the host — writes the published binding; `@block/context` watches
    // the value, so every route in lands here.
    engine.getContextById('scope').setBindingValue('_timerange', { start: 5, end: 10 });
    await settleRetries(engine);

    expect(engine.buildSnapshot().errorCount).toBe(0);

    engine.dispose();
  });

  test('an idempotent re-publish of the current window is not a change', async () => {
    let mounts = 0;
    const engine = await createPreloadedEngine({
      '@block/window_reader': () => {
        mounts++;
        useAsyncValue(useContext<{ start: number }>('_timerange'));
        throw new Error('always broken');
      },
    });

    const window = { start: 0, end: 1 };
    engine.render({
      '@block/context': {
        id: 'scope',
        extend: { _timerange: { '@expr/state': { defaults: window } } },
        block: { '@block/window_reader': {} },
      },
    } as never);
    await settleRetries(engine);
    expect(mounts).toBe(1);

    // Re-publishing the window it already has is not an input change, so it
    // must not spend a retry.
    engine.getContextById('scope').setBindingValue('_timerange', window);
    await settleRetries(engine);

    expect(mounts).toBe(1);

    engine.dispose();
  });

  test('recovers when the filter that broke it is removed', async () => {
    // The reported bug, in the shape `useQuery` actually has: the filter set
    // feeds a `switchMap` that executes, and a failing execution kills the
    // subscription to the filters along with it — so the block cannot see the
    // filter go away. `@block/context` publishes the filter scope and calls
    // `resetErroredNodes` on its behalf.
    const api = createFilterAPI({});
    const handle = api.add(filterFromSQL('bad_column = 1'));

    const engine = await createPreloadedEngine({
      '@block/query_reader': () => {
        const filterAPI = useAsyncValue(useFilterContext());
        const rows$ = useMemo(
          () =>
            (filterAPI ? filterAPI.allFilters$ : of([])).pipe(
              switchMap((filters) =>
                filters.some((filter) => filterSQL(filter).includes('bad_column'))
                  ? throwError(() => new Error('Unknown identifier bad_column'))
                  : of('rows'),
              ),
              abortableShareReplay(),
            ),
          [filterAPI],
        );
        return { '@element/query_reader': { rows: useAsyncValue(useObservable(rows$)) } };
      },
    });

    engine.render({
      '@block/context': {
        extend: { [FILTER_CONTEXT_KEY]: { '@expr/literal': api } },
        block: { '@block/query_reader': {} },
      },
    } as never);
    await engine.waitUntilSettled();
    expect(engine.buildSnapshot().errorCount).toBe(1);

    api.remove(handle);
    await settleRetries(engine);

    const snapshot = engine.buildSnapshot();
    expect(snapshot.errorCount).toBe(0);

    engine.dispose();
  });
});
