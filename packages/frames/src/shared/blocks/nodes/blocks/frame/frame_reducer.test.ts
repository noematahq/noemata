import { BehaviorSubject, EMPTY } from 'rxjs';
import { describe, expect, test } from 'vitest';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import {
  fixedPageRuntimeLease,
  frameRuntimeResolver,
  pageRuntimeWith,
} from '../../testing/frame_runtime_resolver.ts';
import {
  noRouteResolvePage,
  type FrameResolver,
  type PageRuntime,
} from '../../../../db/frame_resolver.ts';
import type { FrameRuntime } from '../../../../db/frame_runtime.ts';
import { splitFrameId } from '../../../../store/frame_id.ts';
import { staticFrameResolver } from '../../testing/static_frame_resolver.ts';
import { frameDocumentKind } from '../../../../document/frame_document_kind.ts';
import { RootFrameContext, useFrameRuntime } from '../../../runtime/db_runtime_context.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useOptionalContext } from '../../../runtime/hooks/use_context.ts';
import { useEffect } from '../../../runtime/hooks/use_effect.ts';
import { useRef } from '../../../runtime/hooks/use_ref.ts';
import { elementResult, type Reducer } from '../../../runtime/reducer.ts';
import { TIMERANGE_CONTEXT_KEY, TimerangeContext } from '../../../runtime/timerange_context.ts';
import {
  createFilterAPI,
  FILTER_CONTEXT_KEY,
  useFilterContext,
  type FilterAPI,
} from '../../../runtime/filter_context.ts';
import { allFilters } from '../../../runtime/filter_test_helpers.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { createMockCommandRunner } from '../../../../commands/testing/mock_command_runner.ts';
import { documentFromDefinition } from '../../../../testing/document_from_definition.ts';

/**
 * A mock runtime whose document page is `page`. `@block/frame` should NOT
 * render this page — it's here only so a probe on it can prove it stays unrendered.
 */
function embeddedRuntime(page: unknown, path: string): PageRuntime {
  const definition = { title: 'Embedded', view: { tables: {} }, page } as FrameDefinition;
  return createMockFrameRuntime({
    document: documentFromDefinition(frameDocumentKind, definition, { path }),
  });
}

/** Publishes the filter scope in effect, so a test can assert what reached it. */
function makeFilterProbe(captured: { api?: FilterAPI }): Reducer {
  return {
    reduce: () => {
      const api = useAsyncValue(useFilterContext());
      useEffect(() => {
        if (api) {
          captured.api = api;
        }
        return undefined;
      }, [api]);
      return elementResult({ '@element/probe': {} });
    },
  };
}

interface Captured {
  runtime?: FrameRuntime;
  timerange?: unknown;
}

/**
 * What a {@link makeCountingProbe} block publishes about its own lifecycle:
 * the runtime in scope, how many times it has rendered, and how many times it
 * has mounted / been torn down. A node that *reconciles* in place re-renders
 * (renders climbs) without its `useRef` resetting or its `useEffect` cleanup
 * firing (mounts stays 1, disposes stays 0); a *remount* resets the ref and
 * runs the cleanup.
 */
interface LifecycleCaptured {
  runtime?: FrameRuntime;
  renders: number;
  mounts: number;
  disposes: number;
}

/**
 * Probe block: publishes the frame runtime + timerange visible at its
 * position so the surrounding test can assert what scope it resolved in.
 */
function makeProbe(captured: Captured): Reducer {
  return {
    reduce: () => {
      captured.runtime = useFrameRuntime();
      captured.timerange = useAsyncValue(useOptionalContext(TimerangeContext));
      return elementResult({ '@element/probe': {} });
    },
  };
}

/**
 * Probe block that records its render count (via a persistent `useRef`) and
 * mount/dispose count (via a `[]`-dep `useEffect`), so a test can tell an
 * in-place reconcile apart from a teardown-and-recreate.
 */
function makeCountingProbe(captured: LifecycleCaptured): Reducer {
  return {
    reduce: () => {
      const ref = useRef({ count: 0 });
      ref.current.count += 1;
      captured.renders = ref.current.count;
      captured.runtime = useFrameRuntime();
      useEffect(() => {
        captured.mounts += 1;
        return () => {
          captured.disposes += 1;
        };
      }, []);
      return elementResult({ '@element/probe': {} });
    },
  };
}

describe('@block/frame', () => {
  test('renders its child subtree against the borrowed runtime, not the embedded page', async () => {
    const child: Captured = {};
    const page: Captured = {};
    // The embedded frame's own page carries `@block/page-probe`; if it were
    // (wrongly) pulled in, `page.runtime` would be set.
    const embedded = embeddedRuntime({ '@block/page-probe': {} }, '@frames/embedded.frame.json');
    const host = createMockFrameRuntime();
    const resolver = frameRuntimeResolver(embedded);

    const engine = await createTestEngine(
      { '@block/probe': makeProbe(child), '@block/page-probe': makeProbe(page) },
      undefined,
      undefined,
      host,
      resolver,
    );

    await renderAndSettle(engine, {
      '@block/frame': { route: 'embedded', block: { '@block/probe': {} } },
    });

    // The authored child renders, scoped to the embedded runtime…
    expect(child.runtime).toBe(embedded);
    expect(child.runtime).not.toBe(host);
    // …and the embedded frame's own page is not pulled in.
    expect(page.runtime).toBeUndefined();

    engine.dispose();
  });

  test('accepts the child inline via a `@block/...` key (WithBlock)', async () => {
    const child: Captured = {};
    const page: Captured = {};
    const embedded = embeddedRuntime({ '@block/page-probe': {} }, '@frames/embedded.frame.json');
    const resolver = frameRuntimeResolver(embedded);

    const engine = await createTestEngine(
      { '@block/probe': makeProbe(child), '@block/page-probe': makeProbe(page) },
      undefined,
      undefined,
      undefined,
      resolver,
    );

    // Inline notation: the `@block/probe` key sits alongside `id`, with no
    // explicit `block` wrapper.
    await renderAndSettle(engine, { '@block/frame': { route: 'embedded', '@block/probe': {} } });

    expect(child.runtime).toBe(embedded);
    // The inline child renders instead of the embedded page.
    expect(page.runtime).toBeUndefined();

    engine.dispose();
  });

  test('re-resolves when the id changes', async () => {
    const child: Captured = {};
    const a = embeddedRuntime({ '@block/page-probe': {} }, '@frames/a.frame.json');
    const b = embeddedRuntime({ '@block/page-probe': {} }, '@frames/b.frame.json');
    const resolver = staticFrameResolver(async (frameId) => (frameId === 'b' ? b : a));

    const engine = await createTestEngine(
      { '@block/probe': makeProbe(child), '@block/page-probe': makeProbe({}) },
      undefined,
      undefined,
      undefined,
      resolver,
    );

    await renderAndSettle(engine, {
      '@block/frame': { route: 'a', block: { '@block/probe': {} } },
    });
    expect(child.runtime).toBe(a);

    engine.render({ '@block/frame': { route: 'b', block: { '@block/probe': {} } } });
    await engine.waitUntilSettled();
    expect(child.runtime).toBe(b);

    engine.dispose();
  });

  test('inherits the timerange from the surrounding context', async () => {
    const child: Captured = {};
    const embedded = embeddedRuntime({ '@block/page-probe': {} }, '@frames/embedded.frame.json');
    const resolver = frameRuntimeResolver(embedded);

    const engine = await createTestEngine(
      { '@block/probe': makeProbe(child), '@block/page-probe': makeProbe({}) },
      undefined,
      undefined,
      undefined,
      resolver,
    );

    const timerange = { marker: 'host-timerange' };
    await renderAndSettle(engine, {
      '@block/context': {
        extend: { [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': timerange } },
        block: { '@block/frame': { route: 'embedded', block: { '@block/probe': {} } } },
      },
    });

    // The child does not re-seed the timerange — it reads the host's value
    // through context inheritance, so `settings.default_timerange` is ignored
    // on anything but the outermost frame.
    expect(child.timerange).toBe(timerange);

    engine.dispose();
  });

  /**
   * The counterpart to the timerange, and deliberately the opposite: a host
   * filter is scoped to the HOST view's table identifiers, which the embedded
   * view need not define at all — `levelSpec` rejects a filter naming a
   * table its view doesn't have. So the embed opens a fresh, parentless scope.
   */
  test('does not inherit the surrounding filter scope', async () => {
    const captured: { api?: FilterAPI } = {};
    const embedded = embeddedRuntime({ '@block/page-probe': {} }, '@frames/embedded.frame.json');
    const resolver = frameRuntimeResolver(embedded);

    const engine = await createTestEngine(
      {
        '@block/filter-probe': makeFilterProbe(captured),
        '@block/page-probe': makeProbe({}),
      },
      undefined,
      undefined,
      undefined,
      resolver,
    );

    const hostAPI = createFilterAPI({});
    hostAPI.add({
      expression: { sql: "ServiceName = 'web'", parameters: {} },
      label: 'host',
      tables: ['traces'],
    });

    await renderAndSettle(engine, {
      '@block/context': {
        extend: { [FILTER_CONTEXT_KEY]: { '@expr/literal': hostAPI } },
        block: { '@block/frame': { route: 'embedded', block: { '@block/filter-probe': {} } } },
      },
    });

    expect(captured.api).toBeDefined();
    expect(captured.api).not.toBe(hostAPI);
    expect(await allFilters(captured.api!)).toEqual([]);

    engine.dispose();
  });

  test("seeds `_timerange` from the route's `settings.default_timerange`", async () => {
    const child: Captured = {};
    const embedded = embeddedRuntime({ '@block/page-probe': {} }, '@frames/embedded.frame.json');
    const resolved = pageRuntimeWith(embedded, {
      // What `FrameStore` folds out of the route chain.
      settings: { default_timerange: { from: { value: -30, unit: 'minutes' }, label: 'L30' } },
    });
    const resolver = staticFrameResolver(async () => resolved);

    const engine = await createTestEngine(
      { '@block/probe': makeProbe(child), '@block/page-probe': makeProbe({}) },
      undefined,
      undefined,
      undefined,
      resolver,
    );

    // No `@block/page` anywhere — this is the Markdown-file shape, where the
    // frame boundary is the only thing that can bind a window.
    await renderAndSettle(engine, {
      '@block/frame': { route: 'embedded', block: { '@block/probe': {} } },
    });

    expect(child.timerange).toMatchObject({
      from: { value: -30, unit: 'minutes' },
      label: 'L30',
      start: expect.any(Number),
      end: expect.any(Number),
    });

    engine.dispose();
  });

  test('falls back to the built-in window when settings declare none', async () => {
    const child: Captured = {};
    // The embedded definition declares no `settings`, so the resolver derives
    // an empty set — the same shape a route with nothing in its chain resolves.
    const embedded = embeddedRuntime({ '@block/page-probe': {} }, '@frames/embedded.frame.json');

    const engine = await createTestEngine(
      { '@block/probe': makeProbe(child), '@block/page-probe': makeProbe({}) },
      undefined,
      undefined,
      undefined,
      frameRuntimeResolver(embedded),
    );

    await renderAndSettle(engine, {
      '@block/frame': { route: 'embedded', block: { '@block/probe': {} } },
    });

    expect(child.timerange).toMatchObject({ from: { value: -15, unit: 'minutes' } });

    engine.dispose();
  });

  test('formats `id` with `params` into the frameId it resolves', async () => {
    const embedded = embeddedRuntime({ '@block/page-probe': {} }, '@frames/embedded.frame.json');
    let resolvedId: string | undefined;
    const resolver = staticFrameResolver(async (frameId) => {
      resolvedId = frameId;
      return embedded;
    });

    const engine = await createTestEngine(
      { '@block/probe': makeProbe({}), '@block/page-probe': makeProbe({}) },
      undefined,
      undefined,
      undefined,
      resolver,
    );

    await renderAndSettle(engine, {
      '@block/frame': {
        route: 'services/{ServiceName}',
        params: { ServiceName: 'checkout' },
        block: { '@block/probe': {} },
      },
    });

    // `{ServiceName}` is substituted from params to form the frame id.
    expect(resolvedId).toBe('services/checkout');

    engine.dispose();
  });

  test('encodes a slash-bearing param value into one segment', async () => {
    const embedded = embeddedRuntime({ '@block/page-probe': {} }, '@frames/embedded.frame.json');
    let resolvedId: string | undefined;
    const resolver = staticFrameResolver(async (frameId) => {
      resolvedId = frameId;
      return embedded;
    });

    const engine = await createTestEngine(
      { '@block/probe': makeProbe({}), '@block/page-probe': makeProbe({}) },
      undefined,
      undefined,
      undefined,
      resolver,
    );

    await renderAndSettle(engine, {
      '@block/frame': {
        route: 'services/{ServiceName}/operations/{Operation}',
        params: { ServiceName: 'checkout', Operation: 'oteldemo.CheckoutService/PlaceOrder' },
        block: { '@block/probe': {} },
      },
    });

    // The `/` inside the value is encoded, so the store's per-segment decode
    // recovers the value instead of splitting the id into an extra segment.
    expect(resolvedId).toBe('services/checkout/operations/oteldemo.CheckoutService%2FPlaceOrder');
    expect(splitFrameId(resolvedId!)).toEqual([
      'services',
      'checkout',
      'operations',
      'oteldemo.CheckoutService/PlaceOrder',
    ]);

    engine.dispose();
  });

  test('resolves an `frame_id` verbatim, without re-encoding it', async () => {
    const embedded = embeddedRuntime({ '@block/page-probe': {} }, '@frames/embedded.frame.json');
    let resolvedId: string | undefined;
    const resolver = staticFrameResolver(async (frameId) => {
      resolvedId = frameId;
      return embedded;
    });

    const engine = await createTestEngine(
      { '@block/probe': makeProbe({}), '@block/page-probe': makeProbe({}) },
      undefined,
      undefined,
      undefined,
      resolver,
    );

    // What `frame.route?.frameId` holds — already segment-encoded. Re-encoding
    // it would double-escape (`%2F` → `%252F`) and the store's single decode
    // would then bind a still-encoded param value.
    const instanceId = 'services/checkout/operations/oteldemo.CheckoutService%2FPlaceOrder';
    await renderAndSettle(engine, {
      '@block/frame': { frame_id: instanceId, block: { '@block/probe': {} } },
    });

    expect(resolvedId).toBe(instanceId);
    expect(splitFrameId(resolvedId!)).toEqual([
      'services',
      'checkout',
      'operations',
      'oteldemo.CheckoutService/PlaceOrder',
    ]);

    engine.dispose();
  });

  test('resolves an `frame_id` read from an expression', async () => {
    const embedded = embeddedRuntime({ '@block/page-probe': {} }, '@frames/embedded.frame.json');
    let resolvedId: string | undefined;
    const resolver = staticFrameResolver(async (frameId) => {
      resolvedId = frameId;
      return embedded;
    });
    const captured: Captured = {};
    const engine = await createTestEngine(
      { '@block/probe': makeProbe(captured), '@block/page-probe': makeProbe({}) },
      undefined,
      undefined,
      undefined,
      resolver,
    );

    // This supports pages that read the frame id from data, such as
    // a detection's observed frame.
    await renderAndSettle(engine, {
      '@block/context': {
        extend: { subject: { '@expr/literal': 'services/checkout' } },
        block: {
          '@block/frame': {
            frame_id: { '@expr/get': 'subject' },
            block: { '@block/probe': {} },
          },
        },
      },
    });

    expect(resolvedId).toBe('services/checkout');
    expect(captured.runtime).toBe(embedded);

    engine.dispose();
  });

  test('hot-reloads the frame in place when the resolver signals a revision change', async () => {
    const page: LifecycleCaptured = { renders: 0, mounts: 0, disposes: 0 };
    // Two runtimes for the same frame id — the "before" and "after" of an edit.
    const before = embeddedRuntime({ '@block/page-probe': {} }, '@frames/embedded.frame.json');
    const after = embeddedRuntime({ '@block/page-probe': {} }, '@frames/embedded.frame.json');

    // The resolver returns whichever runtime is "current" and exposes a manually
    // tickable revision signal, standing in for a workspace edit being detected.
    const revision$ = new BehaviorSubject(0);
    let current = before;
    const resolver: FrameResolver = {
      resolve: async () => fixedPageRuntimeLease(current),
      resolvePage: noRouteResolvePage,
      commands: createMockCommandRunner(),
      revision$: () => revision$,
      fileChanges$: EMPTY,
    };

    const engine = await createTestEngine(
      { '@block/probe': makeProbe({}), '@block/page-probe': makeCountingProbe(page) },
      undefined,
      undefined,
      undefined,
      resolver,
    );

    await renderAndSettle(engine, {
      '@block/frame': { route: 'embedded', block: { '@block/page-probe': {} } },
    });
    expect(page.runtime).toBe(before);
    expect(page.renders).toBe(1);
    expect(page.mounts).toBe(1);

    // Simulate frame HMR: the store re-resolves to a fresh runtime and ticks the
    // revision — exactly what `FrameStore.revision$` does on an edit. The
    // re-resolve is async (a fresh `resolve()` promise) and doesn't mark the
    // engine dirty synchronously, so drive settle across the delivering
    // microtask until the new runtime lands (in the app the zone re-renders
    // whenever the resolve delivers; there's no `waitUntilSettled` gating it).
    current = after;
    revision$.next(1);
    for (let i = 0; i < 20 && page.runtime !== after; i++) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      await engine.waitUntilSettled();
    }

    // The page reflects the new runtime…
    expect(page.runtime).toBe(after);
    // …having re-rendered in place: the same node instance (its `useRef` kept
    // climbing, its mount effect never re-ran, its cleanup never fired), not a
    // teardown-and-recreate.
    expect(page.renders).toBeGreaterThanOrEqual(2);
    expect(page.mounts).toBe(1);
    expect(page.disposes).toBe(0);

    engine.dispose();
  });

  test('holds the lease of the runtime it renders and of the runtime that one replaced', async () => {
    const page: LifecycleCaptured = { renders: 0, mounts: 0, disposes: 0 };
    const before = embeddedRuntime({ '@block/page-probe': {} }, '@frames/embedded.frame.json');
    const after = embeddedRuntime({ '@block/page-probe': {} }, '@frames/embedded.frame.json');
    const revision$ = new BehaviorSubject(0);
    let current = before;
    // Each resolve opens a numbered lease, and a release appends to the log.
    const log: string[] = [];
    let resolves = 0;
    const resolver: FrameResolver = {
      resolve: async () => {
        const name = `${current === before ? 'before' : 'after'}#${++resolves}`;
        return { runtime: current, [Symbol.dispose]: () => log.push(`${name} released`) };
      },
      resolvePage: noRouteResolvePage,
      commands: createMockCommandRunner(),
      revision$: () => revision$,
      fileChanges$: EMPTY,
    };
    const engine = await createTestEngine(
      { '@block/probe': makeProbe({}), '@block/page-probe': makeCountingProbe(page) },
      undefined,
      undefined,
      undefined,
      resolver,
    );

    await renderAndSettle(engine, {
      '@block/frame': { route: 'embedded', block: { '@block/page-probe': {} } },
    });
    const mounted = log.slice();

    // Two revision ticks in one task: the second resolve replaces the first,
    // whose lease no cycle adopts.
    current = after;
    revision$.next(1);
    revision$.next(2);
    for (let i = 0; i < 20 && page.runtime !== after; i++) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      await engine.waitUntilSettled();
    }
    // The cycle that adopted the next runtime released no runtime that a
    // cycle rendered: a reader outside the cycle may still hold the replaced one.
    const reloaded = log.slice();

    revision$.next(3);
    for (let i = 0; i < 20 && log.length === reloaded.length; i++) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      await engine.waitUntilSettled();
    }
    const reloadedAgain = log.slice();
    engine.dispose();

    expect({ mounted, reloaded, reloadedAgain, unmounted: log }).toEqual({
      mounted: [],
      reloaded: ['after#2 released'],
      reloadedAgain: ['after#2 released', 'before#1 released'],
      unmounted: ['after#2 released', 'before#1 released', 'after#3 released', 'after#4 released'],
    });
  });

  test('seeds the ROOT frame id first-wins: a nested frame inherits the outer id', async () => {
    // The engine's root runtime defines the session; a probe inside a nested
    // `@block/frame` must inherit THAT id, not name itself the root.
    const root = embeddedRuntime({ '@block/page-probe': {} }, '@frames/root.frame.json');
    const inner = embeddedRuntime({ '@block/page-probe': {} }, '@frames/inner.frame.json');
    expect(root.frame.route?.frameId).not.toBe(inner.frame.route?.frameId);
    const resolver = staticFrameResolver(async () => inner);

    const captured: { rootFrameId?: string; runtime?: FrameRuntime } = {};
    const probe: Reducer = {
      reduce: () => {
        captured.rootFrameId = useAsyncValue(useOptionalContext(RootFrameContext))?.route?.frameId;
        captured.runtime = useFrameRuntime();
        return elementResult({ '@element/probe': {} });
      },
    };

    // `root` is seeded as the engine root runtime (mirrors a frameless host);
    // the resolver serves `inner` for the embedded `@block/frame`.
    const engine = await createTestEngine(
      { '@block/probe': probe, '@block/page-probe': makeProbe({}) },
      undefined,
      undefined,
      root,
      resolver,
    );

    await renderAndSettle(engine, {
      '@block/frame': { route: 'inner', block: { '@block/probe': {} } },
    });

    // Root session = the engine's root runtime (first-wins); nearest runtime =
    // the embedded sub-frame the probe actually resolves in.
    expect(captured.rootFrameId).toBe(root.frame.route?.frameId);
    expect(captured.runtime).toBe(inner);

    engine.dispose();
  });

  test.each([
    { root: '@frames/root.frame.json', embedded: true, refused: true },
    { root: '@frames/root.frame.json', embedded: false, refused: false },
    { root: '@frames/ben.local/root.frame.json', embedded: true, refused: false },
  ])(
    'a render whose root is $root embeds a route with local=$embedded: refused=$refused',
    async ({ root: rootPath, embedded, refused }) => {
      // The engine's root runtime is the route the host asked for. A frame below
      // it is a reference a document made, which a shared root must not make
      // to a local route.
      const root = embeddedRuntime({ '@block/page-probe': {} }, rootPath);
      const inner = embeddedRuntime({ '@block/page-probe': {} }, '@frames/inner.frame.json');
      const resolved = pageRuntimeWith(inner, { local: embedded });
      const resolver = staticFrameResolver(async () => resolved);
      const errors: { cause?: unknown }[] = [];
      const probe = { renders: 0 };
      const engine = await createTestEngine(
        {
          '@block/probe': {
            reduce: () => {
              probe.renders += 1;
              return elementResult({ '@element/probe': {} });
            },
          },
        },
        undefined,
        (error) => errors.push(error),
        root,
        resolver,
      );

      await renderAndSettle(engine, {
        '@block/frame': { route: 'inner', block: { '@block/probe': {} } },
      });

      expect({
        rendered: probe.renders > 0,
        errors: errors.map((error) => (error.cause as Error).message),
      }).toEqual(
        refused
          ? {
              rendered: false,
              errors: [
                `Shared definition "${root.frame.route?.frameId}" references machine-local dependency "inner"`,
              ],
            }
          : { rendered: true, errors: [] },
      );

      engine.dispose();
    },
  );
});
