import type { Editor } from '@tiptap/core';
import { mergeNotebookDocs } from './notebook_merge.ts';
import { parseMarkdownToDoc } from './parse.ts';

/**
 * Fold an external rewrite of the document into a live TipTap editor: three-way
 * merge `theirs` (what the rewrite produced, relative to `base`) against the
 * editor's current document and dispatch the result as a transaction. Dispatching
 * — rather than reseeding — lets ProseMirror map the selection through, so the
 * user's cursor survives. Returns the number of regions that conflicted with the
 * user's unsaved edits (kept as the user had them).
 *
 * `base` and `theirs` are parsed against the editor's own schema, not the shared
 * `mdSchema`: ProseMirror compares node types by reference, so nodes from a
 * different schema instance never test equal and every node would look modified.
 */
export function applyExternalMergeToEditor(
  editor: Editor,
  baseBody: string,
  theirsBody: string,
): number {
  const base = parseMarkdownToDoc(editor.schema, baseBody, { cells: true });
  const theirs = parseMarkdownToDoc(editor.schema, theirsBody, { cells: true });
  const { transform, conflicts } = mergeNotebookDocs({ base, mine: editor.state.doc, theirs });
  if (transform.steps.length > 0) {
    const tr = editor.state.tr;
    for (const step of transform.steps) {
      tr.step(step);
    }
    editor.view.dispatch(tr);
  }
  return conflicts;
}
