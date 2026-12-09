import noop from 'lodash-es/noop.js';
import { describe, expect, test } from 'vitest';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import { frameDocumentKind } from '../../../../document/frame_document_kind.ts';
import { staticFrameResolver } from '../../testing/static_frame_resolver.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useOptionalContext } from '../../../runtime/hooks/use_context.ts';
import { elementResult, type Reducer } from '../../../runtime/reducer.ts';
import { TIMERANGE_CONTEXT_KEY, TimerangeContext } from '../../../runtime/timerange_context.ts';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';
import { documentFromDefinition } from '../../../../testing/document_from_definition.ts';

/**
 * A notebook cell's effective window. A scratch notebook has no surrounding
 * `@block/frame` (`notebook_editor.tsx` renders `@block/box > @block/crosshair >
 * @block/md` over a standalone runtime), so nothing is ambient and the fence's
 * own metadata is the only thing that can bind one — which is what makes the
 * `frame=` case observable here rather than shadowed by a host window.
 */
const PACK_WINDOW = { from: { value: -24, unit: 'hours' as const }, label: 'Pack default' };

const CELL = '{ "@block/probe": {} }';

/** Publishes the timerange visible at the cell's position. */
function makeProbe(captured: { timerange?: unknown }): Reducer {
  return {
    reduce: () => {
      captured.timerange = useAsyncValue(useOptionalContext(TimerangeContext));
      return elementResult({ '@element/probe': {} });
    },
  };
}

function fence(meta: string): string {
  return ['```block ' + meta, CELL, '```'].join('\n');
}

/**
 * The reduced cell element the `@element/md` carries, unwrapped from the
 * `@element/lazy` boundary every cell is deferred behind. This engine seeds no
 * viewport, so the cell renders eagerly and `children` is the cell itself.
 */
function cellOutput(root: SnapshotNode): SnapshotNode {
  const lazy = (root.props as { children: SnapshotNode[] }).children[0]!;
  return (lazy.props as { children: SnapshotNode }).children;
}

async function renderCell(meta: string, options?: { ambient?: boolean }) {
  const captured: { timerange?: unknown } = {};
  const definition = {
    settings: { default_timerange: PACK_WINDOW },
    view: { tables: {} },
  } satisfies FrameDefinition;
  const runtime = createMockFrameRuntime({
    document: documentFromDefinition(frameDocumentKind, definition, {
      path: '@frames/pack.frame.json',
    }),
  });
  const engine = await createTestEngine(
    { '@block/probe': makeProbe(captured) },
    undefined,
    noop,
    undefined,
    // The page's settings are the definition's, which `FrameStore` folds out
    // of the pinned frame's route chain.
    staticFrameResolver(async () => runtime),
  );
  const body = { '@block/md': fence(meta) };
  const snapshot = await renderAndSettle(
    engine,
    options?.ambient
      ? {
          '@block/context': {
            extend: { [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 5, end: 6 } } },
            block: body,
          },
        }
      : body,
  );
  return { captured, snapshot, dispose: () => engine.dispose() };
}

describe('notebook cell timerange', () => {
  test('a `frame=` cell resolves that frame’s default window', async () => {
    const { captured, snapshot, dispose } = await renderCell('frame="pack"');
    expect(snapshot.errorCount).toBe(0);
    expect(cellOutput(snapshot.root!).type).toBe('@element/probe');
    // The pinned frame's `settings.default_timerange`, resolved against now —
    // not the unbounded "no window at all" a frameless cell used to get.
    expect(captured.timerange).toMatchObject({
      from: { value: -24, unit: 'hours' },
      label: 'Pack default',
      start: expect.any(Number),
      end: expect.any(Number),
    });
    dispose();
  });

  // `@block/context { frame, timerange, … }` is also the shape `copyBlock`'s
  // envelope emits (`build_standalone_block.ts`), so this pins the copy
  // round-trip too: a copied block keeps the window it was captured at rather
  // than picking up its frame's default when re-hosted somewhere with none.
  test('`from`/`to` on the fence override the frame’s default window', async () => {
    const { captured, snapshot, dispose } = await renderCell(
      'frame="pack" from="2026-06-01T00:00:00Z" to="2026-06-01T01:00:00Z"',
    );
    expect(snapshot.errorCount).toBe(0);
    expect(captured.timerange).toMatchObject({
      start: Date.parse('2026-06-01T00:00:00Z'),
      end: Date.parse('2026-06-01T01:00:00Z'),
    });
    dispose();
  });

  test('`from`/`to` bind a window even with no frame pinned', async () => {
    const { captured, snapshot, dispose } = await renderCell(
      'from="2026-06-01T00:00:00Z" to="2026-06-01T01:00:00Z"',
    );
    expect(snapshot.errorCount).toBe(0);
    expect(captured.timerange).toMatchObject({
      start: Date.parse('2026-06-01T00:00:00Z'),
      end: Date.parse('2026-06-01T01:00:00Z'),
    });
    dispose();
  });

  test('`from`/`to` win over an ambient window too', async () => {
    const { captured, dispose } = await renderCell(
      'frame="pack" from="2026-06-01T00:00:00Z" to="2026-06-01T01:00:00Z"',
      { ambient: true },
    );
    expect(captured.timerange).toMatchObject({
      start: Date.parse('2026-06-01T00:00:00Z'),
      end: Date.parse('2026-06-01T01:00:00Z'),
    });
    dispose();
  });

  test('a `frame=` cell under a host window inherits the host, not the frame’s default', async () => {
    // A versioned notebook renders inside `@block/frame`, so a host window is
    // ambient. `frame=` binds that frame's *view*; the window stays the host's,
    // matching how an embedded `@block/frame` behaves anywhere else.
    const { captured, dispose } = await renderCell('frame="pack"', { ambient: true });
    expect(captured.timerange).toEqual({ start: 5, end: 6 });
    dispose();
  });
});
