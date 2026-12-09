import { mergeAttributes, Node } from '@tiptap/core';
import { NOTEBOOK_BLOCK } from './constants.ts';

/**
 * Attributes a newly-created block is seeded with: an empty `{}` body plus the
 * fence metadata snapshotted from the host's current view (frame + time window).
 * `title` is intentionally omitted — it's authored later, not at creation.
 */
export interface NotebookBlockPrefill {
  source: string;
  frame?: string;
  from?: string;
  to?: string;
}

/**
 * TipTap node for an embedded ```block / ```sql fence — schema only (no React
 * node view), so the static renderer and the markdown parser can use it without
 * pulling in the editor. An atom whose `source` attribute holds the cell body
 * (a `@block/*` JSON definition, or a SQL query when `lang` is `'sql'`) and whose
 * `title`/`frame`/`from`/`to` attributes carry the fence's metadata (the
 * `key="value"` info string); the read-only editor extends it with a node view
 * (see `editor.tsx`).
 */
export const NotebookBlock = Node.create({
  name: NOTEBOOK_BLOCK,
  group: 'block',
  atom: true,
  selectable: false,
  draggable: false,
  isolating: true,

  addAttributes() {
    return {
      source: { default: '' },
      // The source as of the cell's last run. Drives the engine (the run body)
      // while `source` drives the saved file, so editing persists without
      // re-running until the user explicitly runs (see `block_node_view`). Held
      // in editor state only — never serialized to the fence.
      ranSource: { default: null },
      lang: { default: 'block' },
      title: { default: null },
      frame: { default: null },
      from: { default: null },
      to: { default: null },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-notebook-block]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-notebook-block': 'true' })];
  },
});
