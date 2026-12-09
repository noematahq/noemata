import { getSchema } from '@tiptap/core';
import { StarterKit } from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { NotebookBlock } from './block_node.ts';

/**
 * StarterKit configured for in-app links: links render without `target="_blank"`
 * so the global link interceptor routes same-origin/relative hrefs (e.g.
 * `./notes.md`) through the router instead of opening a new window, and
 * `openOnClick` is off so the read-only editor defers the click to that
 * interceptor rather than calling `window.open`.
 */
const starterKit = StarterKit.configure({
  link: { openOnClick: false, HTMLAttributes: { target: null, rel: 'noopener noreferrer' } },
});

/**
 * Prose + GFM tables: rich-text (StarterKit) plus the bundled
 * `Table`/`TableRow`/`TableHeader`/`TableCell` nodes and their editing plugins
 * (the cell nodes carry a built-in `align` attribute, so per-column alignment
 * round-trips through Markdown). The shared base every consumer layers the
 * embedded-block node onto — the read-only editor swaps in a node-view variant,
 * so it can't reuse {@link extensions} directly.
 */
export const proseExtensions = [starterKit, TableKit];

/**
 * The full TipTap extension set for Markdown rendering: {@link proseExtensions}
 * plus the embedded-block node. Shared by the static renderer (no cells) and
 * the schema used to parse Markdown.
 */
export const extensions = [...proseExtensions, NotebookBlock];

/** The ProseMirror schema for {@link extensions}, derived without an editor. */
export const mdSchema = getSchema(extensions);
