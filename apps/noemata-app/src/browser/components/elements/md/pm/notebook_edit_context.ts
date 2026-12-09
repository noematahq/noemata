import { createContext, useContext } from 'react';
import type { EditorCompletionSource } from '../../../../editor/completion.ts';
import type { NotebookBlockPrefill } from './block_node.ts';

/**
 * Fold an external rewrite of the document (e.g. an agent editing the `.md`
 * file) into the live editor: given the `base` the rewrite started from and the
 * `theirs` it produced, the editor three-way merges against its current document
 * and dispatches the result as a transaction (preserving the cursor). Returns
 * the number of regions that conflicted with the user's unsaved edits and were
 * left as the user had them.
 */
export type ApplyExternalChange = (baseBody: string, theirsBody: string) => number;

/**
 * Opts a Markdown document into editing. Provided only by surfaces that own a
 * mutable document (the notebook panel); absent on the read-only `.md` route,
 * which keeps rendering through the static/read-only path. `MdComponent` reads
 * this to decide whether to mount an editable editor.
 */
export interface NotebookEditHandle {
  /**
   * Stable identity of the open document. The editor seeds its content from the
   * Markdown once per `documentKey` and not on later text changes, so saves that
   * round-trip back through the engine never reset the cursor; switching to a
   * different document re-seeds.
   */
  documentKey: string;
  /**
   * The document's current Markdown source, carried here so it stays in lockstep
   * with {@link documentKey}. The editable editor seeds from this rather than the
   * `@block/md` engine output, which arrives a render later (through the async
   * reducer) than `documentKey` does (a direct prop) — seeding from the lagging
   * output makes a re-seed render the *previous* document. Absent for hosts that
   * don't drive seeding (e.g. the embedded-cell handle).
   */
  documentText?: string;
  /** Receives the serialized Markdown after each edit (the saved body). */
  onChange(markdown: string): void;
  /**
   * Receives the run body after each edit — the Markdown the engine should
   * render, with each cell at its last-run source rather than its live edits. The
   * host feeds this (not {@link onChange}'s saved body) to the engine, so editing
   * a cell persists without re-running it until the user explicitly runs.
   */
  onRunBodyChange?(markdown: string): void;
  /**
   * Registers a function that focuses the editor at the end of the document (or
   * `null` to clear it), so the host can route clicks in the empty space below
   * the content back into the editor.
   */
  registerFocusEnd?(focus: (() => void) | null): void;
  /**
   * Registers the editor's {@link ApplyExternalChange} handler (or `null` to
   * clear it), so the host can fold an external rewrite of the file into the live
   * document instead of re-seeding it and dropping unsaved edits.
   */
  registerApplyExternal?(apply: ApplyExternalChange | null): void;
  /**
   * Registers a synchronous flush of one cell's unsaved source-editor text onto
   * its `source` attribute (returns an unregister fn). The host calls every
   * registered flush before {@link registerApplyExternal}'s merge, so in-flight
   * edits the debounced mirror hasn't yet written are seen as committed: a
   * same-cell agent/user collision then resolves as a conflict (user wins)
   * rather than the external `source` silently overwriting the live buffer.
   */
  registerCellFlush?(flush: () => void): () => void;
  /**
   * Attributes to prefill a newly-created block with — an empty body plus the
   * fence metadata snapshotting the host's current view (frame + time window).
   * Called once per block creation.
   */
  getBlockPrefill?(): NotebookBlockPrefill;
  /**
   * Schema-aware completions for a cell's query-text fields (column/scalar/where
   * identifiers, table names). Pass the cell's `frame` frame id (its fence
   * metadata) to scope completions to that frame's view — its tables plus the
   * view scalars/CSEs it defines; omit it for a self-contained cell, which
   * completes against whatever physical table its own `from` names. The returned
   * source is stable per frame. Wired only in edit mode; cells fall back to
   * plain JSON completions when absent.
   */
  getCompletionSource?(frame?: string): EditorCompletionSource;
}

export const NotebookEditContext = createContext<NotebookEditHandle | null>(null);

export function useNotebookEdit(): NotebookEditHandle | null {
  return useContext(NotebookEditContext);
}
