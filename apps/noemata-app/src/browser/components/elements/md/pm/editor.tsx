import { Box, type SystemStyleObject } from '@chakra-ui/react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { EditorContent, ReactNodeViewRenderer, useEditor } from '@tiptap/react';
import { NotebookBlockAutoConvert } from './block_autoconvert.ts';
import { NotebookBlock } from './block_node.ts';
import { NotebookBlockNodeView } from './block_node_view.tsx';
import { EditorKeymap } from './editor_keymap.ts';
import { applyExternalMergeToEditor } from './apply_external_merge.ts';
import { mdSchema, proseExtensions } from './extensions.ts';
import { HeadingIds } from './heading_ids.ts';
import { parseMarkdownToDoc } from './parse.ts';
import {
  serializeDocToMarkdown,
  serializeDocToRunMarkdown,
  serializeRunSignature,
} from './serialize.ts';
import { CellsContext } from './cells_context.ts';
import {
  NotebookEditContext,
  useNotebookEdit,
  type ApplyExternalChange,
  type NotebookEditHandle,
} from './notebook_edit_context.ts';

const notebookBlock = NotebookBlock.extend({
  addNodeView() {
    return ReactNodeViewRenderer(NotebookBlockNodeView);
  },
});

/**
 * Prose and table nodes plus the block node view. Read-only readers add
 * {@link HeadingIds} to give headings anchor IDs. Editable readers omit those
 * IDs because the notebook panel displays its document beside the page.
 */
const readerExtensions = [...proseExtensions, notebookBlock];

/**
 * A flashing block caret (terminal-like) and no focus ring — the editable
 * surface reads as a place to type, not a form field.
 */
const editableStyles: SystemStyleObject = {
  '& .ProseMirror': { caretColor: 'fg', caretShape: 'block', outline: 'none' },
  '& .ProseMirror:focus, & .ProseMirror:focus-visible': { outline: 'none' },
};

/**
 * A document with embedded cells (or any editable document), rendered through a
 * TipTap editor so each ```block fence becomes a node view (its cell card + the
 * reduced output from `cells`).
 *
 * Read-only by default: the editor re-seeds whenever `text` changes, since the
 * engine owns the document. When `onChange` is given the editor is editable and
 * its identity is pinned to `documentKey` instead — it seeds once per document
 * and emits serialized Markdown on every edit, so saves that round-trip back
 * through the engine don't reset the cursor. Embedded blocks stay read-only
 * either way (their source isn't editable yet).
 */
export default function NotebookReader({
  text,
  cells,
  documentKey,
  onChange,
  onRunBodyChange,
}: {
  text: string;
  cells: readonly ReactNode[];
  documentKey?: string;
  onChange?: (markdown: string) => void;
  onRunBodyChange?: (markdown: string) => void;
}) {
  const editable = onChange !== undefined;

  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const onRunBodyChangeRef = useRef(onRunBodyChange);
  useEffect(() => {
    onRunBodyChangeRef.current = onRunBodyChange;
  }, [onRunBodyChange]);

  // The last run signature pushed to the host. Gates the run-body feedback so
  // prose and unrun-source typing don't re-run the engine reduce; re-baselined
  // on re-seed below.
  const lastRunSigRef = useRef<string | undefined>(undefined);

  // Editable: re-parse only on a re-seed (`documentKey`) — `text` is kept in
  // lockstep with it, so the per-keystroke `text` changes that round-trip back
  // would otherwise reparse the whole document only to discard the result (the
  // editor seeds on `documentKey`, not `text`). Read-only: reparse on text change.
  const content = useMemo(
    () => parseMarkdownToDoc(mdSchema, text, { cells: true }).toJSON(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [editable ? documentKey : text],
  );

  // The host's edit handle (e.g. the notebook panel), read above this reader's
  // own provider — supplies the new-block prefill, end-focus routing, and the
  // schema-aware completion source the embedded block source editors use, and
  // the external-change merge hook.
  const host = useNotebookEdit();
  const getBlockPrefill = host?.getBlockPrefill;
  const registerFocusEnd = host?.registerFocusEnd;
  const getCompletionSource = host?.getCompletionSource;
  const registerApplyExternal = host?.registerApplyExternal;

  // Each editable cell registers a flush of its unsaved source-editor text onto
  // its node `source`; run before an external merge so in-flight edits the
  // debounce hasn't written yet are merged as committed (see `applyExternal`).
  // Held as a stable Set (not a ref) so the register/iterate closures never read
  // a ref during render.
  const [cellFlushes] = useState(() => new Set<() => void>());
  const registerCellFlush = useCallback(
    (flush: () => void) => {
      cellFlushes.add(flush);
      return () => {
        cellFlushes.delete(flush);
      };
    },
    [cellFlushes],
  );

  // Provided to the embedded block node views so they know they're editable;
  // forwards the host's completion source so a cell's source editor gets
  // schema-aware query completions.
  const editHandle = useMemo<NotebookEditHandle | null>(
    () =>
      onChange
        ? { documentKey: documentKey ?? '', onChange, getCompletionSource, registerCellFlush }
        : null,
    [onChange, documentKey, getCompletionSource, registerCellFlush],
  );

  const extensions = useMemo(
    () =>
      editable
        ? [
            ...readerExtensions,
            EditorKeymap.configure({ getPrefill: getBlockPrefill }),
            NotebookBlockAutoConvert.configure({ getPrefill: getBlockPrefill }),
          ]
        : [...readerExtensions, HeadingIds],
    [editable, getBlockPrefill],
  );

  const editor = useEditor(
    {
      editable,
      // Focus the document when an editable instance mounts (the notebook panel
      // opening or switching documents), so it's ready to type. TipTap runs this
      // after the view mounts, avoiding the cold-open race a manual focus hits.
      autofocus: editable ? 'end' : false,
      extensions,
      content,
      onUpdate: ({ editor: instance }) => {
        const doc = instance.state.doc;
        onChangeRef.current?.(serializeDocToMarkdown(doc));
        // Only push a new run body — which re-runs the engine reduce and
        // re-renders every cell — when a cell's run-relevant content actually
        // changes (a cell ran, a fence binding changed, or a cell was
        // added/removed/moved). Prose and unrun source edits leave the signature
        // stable, so typing never re-reduces the document. Serializing the run
        // body is itself skipped on the stable path.
        const signature = serializeRunSignature(doc);
        if (signature !== lastRunSigRef.current) {
          lastRunSigRef.current = signature;
          onRunBodyChangeRef.current?.(serializeDocToRunMarkdown(doc));
        }
      },
    },
    // Read-only: rebuild on every engine text change. Editable: pin to the
    // document so the live doc survives the save → re-reduce round-trip.
    editable ? [documentKey] : [content],
  );

  // Re-baseline the run signature whenever the document is (re-)seeded. The host
  // already renders the seeded content, so the first edit shouldn't spuriously
  // push a run body that matches what the engine is already showing.
  useEffect(() => {
    lastRunSigRef.current = editor ? serializeRunSignature(editor.state.doc) : undefined;
  }, [editor, documentKey]);

  // Let the host route clicks in the empty space below the content back into the
  // editor, placing the cursor at the end.
  useEffect(() => {
    if (!editor || !editable || !registerFocusEnd) {
      return;
    }
    registerFocusEnd(() =>
      editor.chain().focus().setTextSelection(editor.state.doc.content.size).run(),
    );
    return () => registerFocusEnd(null);
  }, [editor, editable, registerFocusEnd]);

  // Fold an external rewrite of the file (an agent edit) into the live document:
  // three-way merge against the current doc and dispatch as a transaction, so the
  // user's selection is mapped through rather than reset by a re-seed.
  const applyExternal = useCallback<ApplyExternalChange>(
    (baseBody, theirsBody) => {
      if (!editor) {
        return 0;
      }
      // Promote every cell's unsaved source-editor text onto its node first, so a
      // same-cell collision is resolved by the three-way merge (user wins) rather
      // than the external `source` clobbering the live buffer.
      for (const flush of cellFlushes) {
        flush();
      }
      return applyExternalMergeToEditor(editor, baseBody, theirsBody);
    },
    [editor, cellFlushes],
  );

  useEffect(() => {
    if (!editor || !editable || !registerApplyExternal) {
      return;
    }
    registerApplyExternal(applyExternal);
    return () => registerApplyExternal(null);
  }, [editor, editable, registerApplyExternal, applyExternal]);

  if (!editor) {
    return null;
  }
  const body = (
    <CellsContext.Provider value={cells}>
      <Box css={editable ? editableStyles : undefined}>
        <EditorContent editor={editor} />
      </Box>
    </CellsContext.Provider>
  );
  // Only wrap when editable, so a read-only reader doesn't shadow an editable
  // handle a host may have provided above it.
  return editHandle ? (
    <NotebookEditContext.Provider value={editHandle}>{body}</NotebookEditContext.Provider>
  ) : (
    body
  );
}
