import { describe, expect, test } from 'vitest';
import { of } from 'rxjs';
import { BLOCK_DEFERRED } from '@noemata/frames/shared/blocks/runtime/node.ts';
import { type AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import { createTestEngine, renderAndSettle } from '../nodes/testing/create_test_engine.ts';
import { Context } from './context/context.ts';
import { BlockSuspendSignal } from './engine_errors.ts';
import { useContext } from './hooks/use_context.ts';
import { useState } from './hooks/use_state.ts';
import { elementResult, type DeferredNode, type Reducer, type ReducerResult } from './reducer.ts';
import type { SnapshotNode } from './snapshot.ts';

/**
 * A function in a children position gets a node of its own. The point is what
 * the EMITTER gets: a reducer that hands its work over as a `DeferredNode` has
 * nothing left that can throw, so the element it wrapped that thunk in is
 * guaranteed to render — which is what lets `@element/inspectable` be a real
 * ancestor of the work it wraps, the way a React error boundary can only catch
 * its children.
 */
describe('Engine — deferred children node', () => {
  /** Emits `@element/wrap` around deferred work, like a boundary would. */
  const deferring = (work: DeferredNode): Reducer => ({
    reduce: (): ReducerResult => elementResult({ '@element/wrap': { children: work } }),
  });

  /** The node the deferred work resolved into, beneath the wrapper. */
  const deferred = (root: SnapshotNode | null): SnapshotNode =>
    (root!.props!.children as SnapshotNode) ?? null;

  test('the thunk resolves into a node beneath the emitter', async () => {
    const engine = await createTestEngine({
      '@block/host': deferring(() => elementResult({ '@element/leaf': { ok: true } })),
    });

    const snapshot = await renderAndSettle(engine, { '@block/host': {} } as AbstractBlock);

    expect(snapshot.root!.type).toBe('@element/wrap');
    expect(deferred(snapshot.root).type).toBe('@element/leaf');
    // A node of its own, not folded into the emitter.
    expect(deferred(snapshot.root).id).not.toBe(snapshot.root!.id);
    engine.dispose();
  });

  test('work that throws errors the deferred node, leaving the emitter resolved', async () => {
    const engine = await createTestEngine({
      '@block/host': deferring(() => {
        throw new Error('boom: bad SQL');
      }),
    });

    const snapshot = await renderAndSettle(engine, { '@block/host': {} } as AbstractBlock);

    // The wrapper stands — this is the whole point.
    expect(snapshot.root!.type).toBe('@element/wrap');
    expect(snapshot.root!.error).toBeUndefined();
    expect(deferred(snapshot.root).error?.message).toContain('boom: bad SQL');
    engine.dispose();
  });

  test('work that suspends suspends only the deferred node', async () => {
    const engine = await createTestEngine({
      '@block/host': deferring(() => {
        throw new BlockSuspendSignal();
      }),
    });

    engine.render({ '@block/host': {} } as AbstractBlock);
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    const snapshot = engine.buildSnapshot();

    expect(snapshot.root!.type).toBe('@element/wrap');
    expect(snapshot.root!.suspended).toBeUndefined();
    expect(deferred(snapshot.root).suspended).toBe(true);
    engine.dispose();
  });

  test('a node that produced nothing reports the authored block, not the synthetic one', async () => {
    const engine = await createTestEngine({
      '@block/host': deferring(() => {
        throw new Error('boom');
      }),
    });

    const snapshot = await renderAndSettle(engine, { '@block/host': {} } as AbstractBlock);

    // `@block/(deferred)` is engine machinery: the renderer picks its skeleton
    // shape from this type and `noemata run` names pending nodes by it, so it
    // must read as the block an author wrote.
    expect(deferred(snapshot.root).type).toBe('@block/host');
    expect(deferred(snapshot.root).type).not.toBe(BLOCK_DEFERRED);
    expect(deferred(snapshot.root).error!.readablePath).not.toContain('(deferred)');
    engine.dispose();
  });

  test('the thunk owns hooks that survive the emitter re-rendering', async () => {
    let bump!: (n: number) => void;
    // Counts how many times the deferred body has RUN; `useState` keeps only
    // the value from the first, so a persisted node reports 1 forever and a
    // remounted one reports the current count.
    let runs = 0;
    const engine = await createTestEngine({
      '@block/host': {
        reduce: (): ReducerResult => {
          const [outer, setOuter] = useState(0);
          bump = setOuter;
          return elementResult({
            '@element/wrap': {
              outer,
              children: () => {
                runs += 1;
                const [firstRun] = useState(runs);
                return elementResult({ '@element/leaf': { firstRun, runs } });
              },
            },
          });
        },
      },
    });

    await renderAndSettle(engine, { '@block/host': {} } as AbstractBlock);
    const firstId = deferred(engine.buildSnapshot().root).id;

    bump(1);
    await engine.waitUntilSettled();

    const snapshot = engine.buildSnapshot();
    expect(snapshot.root!.props).toMatchObject({ outer: 1 });
    // Same node (a fresh closure each cycle must not remount it), and its hook
    // state is the one it was created with.
    expect(deferred(snapshot.root).id).toBe(firstId);
    expect(deferred(snapshot.root).props).toMatchObject({ firstRun: 1 });
    expect(runs).toBeGreaterThan(1);
    engine.dispose();
  });

  test('the thunk may publish a context its own descendants read', async () => {
    const engine = await createTestEngine({
      '@block/host': {
        reduce: (): ReducerResult =>
          elementResult({
            '@element/wrap': {
              children: (): ReducerResult => {
                const context = new Context();
                context.set('published', of('from-deferred'));
                return { children: { '@block/reader': {} }, context };
              },
            },
          }),
      },
      '@block/reader': {
        reduce: (): ReducerResult => {
          // Reads the context the DEFERRED node published — proving it lands on
          // that node and covers its descendants.
          const seen = useContext<string>('published');
          return elementResult({ '@element/leaf': { seen } });
        },
      },
    });

    const snapshot = await renderAndSettle(engine, { '@block/host': {} } as AbstractBlock);

    expect(deferred(snapshot.root).props).toMatchObject({
      seen: { state: 'resolved', value: 'from-deferred' },
    });
    engine.dispose();
  });

  test('deferred work that resolves to a fragment is not collapsed away', async () => {
    // Fragments are erased from the snapshot, and erasing drops the node's
    // `suspended` / `error` with them. A deferred node holds exactly that
    // state on behalf of the boundary above it, so it must never be collapsed
    // — in any position.
    const engine = await createTestEngine({
      '@block/host': {
        reduce: (): ReducerResult =>
          elementResult({
            '@element/wrap': {
              // A record slot, where a plain fragment WOULD be inlined.
              children: {
                body: (): ReducerResult =>
                  elementResult({
                    '@element/fragment': { children: { '@block/leaf': {} } },
                  }),
              },
            },
          }),
      },
      '@block/leaf': {
        reduce: (): ReducerResult => elementResult({ '@element/leaf': {} }),
      },
    });

    const snapshot = await renderAndSettle(engine, { '@block/host': {} } as AbstractBlock);

    const body = (snapshot.root!.props!.children as { body: SnapshotNode }).body;
    expect(body.id).toContain('/body');
    expect(body.type).toBe('@element/fragment');
    engine.dispose();
  });

  test('deferred work resolving to a fragment survives an array position too', async () => {
    // `buildOrInlineFragmentArray` is the second collapse path; both must
    // honour `mayCollapse` or an array-positioned deferred node loses the
    // `suspended` / `error` it holds for the boundary above it.
    const engine = await createTestEngine({
      '@block/host': {
        reduce: (): ReducerResult =>
          elementResult({
            '@element/wrap': {
              children: [
                (): ReducerResult =>
                  elementResult({
                    '@element/fragment': { children: { '@block/leaf': {} } },
                  }),
              ],
            },
          }),
      },
      '@block/leaf': {
        reduce: (): ReducerResult => elementResult({ '@element/leaf': {} }),
      },
    });

    const snapshot = await renderAndSettle(engine, { '@block/host': {} } as AbstractBlock);

    const [first] = snapshot.root!.props!.children as SnapshotNode[];
    expect(first.type).toBe('@element/fragment');
    engine.dispose();
  });

  test('the synthetic type cannot hijack a registered block, even the near-miss name', async () => {
    // The engine short-circuits its own type before consulting the registry, so
    // a bare identifier would silently hijack whatever is registered under it —
    // which is what `@block/(deferred)`'s parentheses rule out. `@block/deferred`
    // is the closest a real block can get.
    const engine = await createTestEngine({
      '@block/deferred': {
        reduce: (): ReducerResult => elementResult({ '@element/leaf': { registered: true } }),
      },
    });

    const snapshot = await renderAndSettle(engine, { '@block/deferred': {} } as AbstractBlock);

    expect(snapshot.root!.props).toMatchObject({ registered: true });
    engine.dispose();
  });
});
