import { useCallback, useMemo, useRef, useState } from 'react';
import { Box } from '@chakra-ui/react';
import { block } from '@noemata/frames-schema/blocks/block.ts';
import { STANDALONE_DOCUMENT } from '@noemata/frames/shared/document/standalone_document.ts';
import type { DBViewMetadata } from '@noemata/frames/shared/db/db_view_metadata.ts';
import type { EditorCompletionSource } from '../../editor/completion.ts';
import { DocumentSurfaceContext } from '../elements/document_surface_context.tsx';
import {
  createBlockCompletionSource,
  leasedFrameMetadata,
} from '../notebook/block_completion_source.ts';
import {
  NotebookEditContext,
  type ApplyExternalChange,
  type NotebookEditHandle,
} from '../elements/md/pm/notebook_edit_context.ts';
import { FrameBlockRenderer } from '../../pages/frame_detail/frame_block_renderer.tsx';
import { notebookRenderRoot, useRenderRoot } from '../../pages/frame_detail/render_root.ts';
import { useCurrentViewRegistry } from '../current_view/use_current_view.ts';
import { usePageRenderHost } from '../../workspace/use_page_render_host.ts';
import type { NotebookBlockPrefill } from '../elements/md/pm/block_node.ts';
import { buildBlockPrefill, timerangeSnapshot } from './notebook_block_prefill.ts';
import { useStandaloneRuntime } from './use_standalone_runtime.ts';

/**
 * The notebook body: the Markdown notebook rendered through the same engine as
 * frames (`@block/md` inside a `@block/box`), but editable. The body has no
 * surrounding frame, so a standalone runtime is seeded on the engine root (keyed
 * to the notebook's file path) — cells can run queries against the database (raw
 * SQL over real tables), just without a frame's view columns/scalars/filters or
 * time-scoping. A cell that pins a `frame` resolves that frame and shadows the
 * standalone runtime for its subtree.
 *
 * Editing flows back out through {@link NotebookEditContext}: the editor emits
 * serialized Markdown on each edit, which the container saves and feeds back as
 * `body` to keep the live cells in sync. `documentKey` pins the editor's
 * identity so that round-trip never resets the cursor.
 *
 * The body fills the panel; clicking the empty space below the content focuses
 * the editor at the end (registered via {@link NotebookEditContext}), so there
 * is always somewhere to click and type even when the document is short or ends
 * in a block.
 */
export function NotebookEditor({
  documentKey,
  documentPath,
  body,
  onChange,
  onRegisterApplyExternal,
}: {
  documentKey: string;
  /**
   * The notebook's workspace file path, or `null` for an unsaved draft. Scopes
   * the standalone runtime's persisted state per notebook (`documentKey` is an
   * ephemeral per-switch counter, so it can't — reopening the same notebook must
   * restore its state). A draft falls back to `documentKey` until it's saved.
   */
  documentPath: string | null;
  body: string;
  onChange(markdown: string): void;
  onRegisterApplyExternal(apply: ApplyExternalChange | null): void;
}) {
  // The session's host resolves the frames that cells bind and owns the empty view.
  const host = usePageRenderHost();

  // Per-cell query-text completions. A self-contained cell (no `frame`) uses one
  // frame-less autocomplete: each completion is scoped per-request to the cell's
  // own nearest `from` (inside `createBlockCompletionSource`), and the empty view
  // DESCRIBEs whatever physical table that names. A frame-bound cell completes
  // against its frame's runtime — the same one the host hands the
  // rendering blocks, so editor and block scope share a single autocomplete per
  // frame — resolved lazily (deferred until a completion is actually needed, and
  // only once the cursor sits on a query-text field); a resolution failure (e.g.
  // a frame needing query params the cell doesn't carry) degrades to the
  // frame-less view. The caller (`NotebookBlockNodeView`) memoizes the source per
  // cell for a stable identity.
  const framelessAutocomplete = useMemo(() => {
    let metadata: Promise<DBViewMetadata> | undefined;
    return () =>
      (metadata ??= host.engine
        .discover(host.emptyView)
        .then((view) => host.engine.metadata(view)));
  }, [host]);
  const getCompletionSource = useCallback(
    (frame?: string): EditorCompletionSource =>
      createBlockCompletionSource(async () => {
        if (frame) {
          try {
            return await leasedFrameMetadata(host, frame);
          } catch {
            // A frame that does not resolve completes against the empty view.
          }
        }
        // The host owns the empty view, so its lookups hold no lease.
        return { metadata: await framelessAutocomplete(), [Symbol.dispose]: () => {} };
      }),
    [host, framelessAutocomplete],
  );

  // The engine renders the *run* body — each cell at its last-run source — not
  // the saved `body`, so editing a cell persists (via `onChange`) without
  // re-running it. The editor pushes a new run body only when a cell is run; it
  // resets to the saved body on a document switch (a new `documentKey`).
  const [runBody, setRunBody] = useState(body);
  const [runBodyKey, setRunBodyKey] = useState(documentKey);
  if (documentKey !== runBodyKey) {
    setRunBodyKey(documentKey);
    setRunBody(body);
  }

  // Wrap the body in `@block/crosshair` so charts across cells share a synced
  // crosshair + tooltip, mirroring what `@block/page` injects for frames. Brushing
  // is disabled (`brush: false`): the notebook has no page-level writable timerange
  // for a brush to commit into (each cell carries its own timerange).
  const rootBlock = useMemo(
    () =>
      block('@block/box', {
        block: block('@block/crosshair', { brush: false, block: block('@block/md', runBody) }),
      }),
    [runBody],
  );

  // No surrounding frame, so seed a standalone runtime at the engine root; its
  // cells resolve it for queries. Keyed to the file path so persisted cell state
  // scopes per notebook (a draft has no path yet — fall back to `documentKey`).
  // A cell's `frame` fence still resolves and shadows it.
  const standaloneRuntime = useStandaloneRuntime(host, documentPath ?? documentKey);
  const root = useRenderRoot(notebookRenderRoot(documentPath, STANDALONE_DOCUMENT.local));

  const focusEndRef = useRef<(() => void) | null>(null);
  const registerFocusEnd = useCallback((focus: (() => void) | null) => {
    focusEndRef.current = focus;
  }, []);

  // The deepest registered view (which frame + window the main view shows) is
  // read on demand at block-creation time, so `getBlockPrefill` stays a stable
  // callback and always sees the current view.
  const viewRegistry = useCurrentViewRegistry();
  const getBlockPrefill = useCallback((): NotebookBlockPrefill => {
    const view = viewRegistry.current();
    const frameId = view?.frame?.frame_id ?? null;
    return buildBlockPrefill({
      frameId,
      timerange: frameId ? timerangeSnapshot(view?.context?.timerange ?? null) : null,
    });
  }, [viewRegistry]);

  const edit = useMemo<NotebookEditHandle>(
    () => ({
      documentKey,
      documentText: body,
      onChange,
      onRunBodyChange: setRunBody,
      registerFocusEnd,
      registerApplyExternal: onRegisterApplyExternal,
      getBlockPrefill,
      getCompletionSource,
    }),
    [
      documentKey,
      body,
      onChange,
      registerFocusEnd,
      onRegisterApplyExternal,
      getBlockPrefill,
      getCompletionSource,
    ],
  );

  // Clicking the empty space (not the editor content) focuses the end.
  const onBackgroundClick = useCallback((event: React.MouseEvent<HTMLElement>) => {
    if (!(event.target as HTMLElement).closest('.ProseMirror')) {
      focusEndRef.current?.();
    }
  }, []);

  return (
    <NotebookEditContext.Provider value={edit}>
      <DocumentSurfaceContext.Provider value={true}>
        <Box minHeight="100%" onClick={onBackgroundClick}>
          {standaloneRuntime !== null && (
            <FrameBlockRenderer
              block={rootBlock}
              frameResolver={host}
              frameId={null}
              rootRuntime={standaloneRuntime}
              root={root}
            />
          )}
        </Box>
      </DocumentSurfaceContext.Provider>
    </NotebookEditContext.Provider>
  );
}
