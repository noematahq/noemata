import { Box } from '@chakra-ui/react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { cellLang } from '@noemata/frames/shared/blocks/nodes/blocks/md/markdown_cells.ts';
import { CellFramePicker } from '../../../notebook/cell_frame_picker.tsx';
import { CellTimerangePicker } from '../../../notebook/cell_timerange_picker.tsx';
import { NotebookBlockCard } from '../../../notebook/notebook_block_card.tsx';
import { PROSE_ISLAND_ATTR } from '../prose_styles.ts';
import { attrString } from './attrs.ts';
import { consumeBlockCreated } from './block_focus_signal.ts';
import { useCellOutput } from './cells_context.ts';
import { NOTEBOOK_BLOCK } from './constants.ts';
import { useNotebookEdit } from './notebook_edit_context.ts';
import { useSourceDoc } from './use_source_doc.ts';

/** Idle time after a source edit before it's mirrored to the saved body (throttles serialization). */
const SAVE_MIRROR_DEBOUNCE_MS = 400;

/** Cursor offset just inside the opening brace of a freshly-created `{}` body. */
function prefillCursorOffset(source: string): number {
  const open = source.indexOf('{');
  return open >= 0 ? open + 1 : 0;
}

/** Position of an embedded-block node among its siblings (document order). */
function blockIndexAt(props: NodeViewProps): number {
  const pos = props.getPos();
  if (pos === undefined) {
    return 0;
  }
  let index = 0;
  let result = 0;
  props.editor.state.doc.forEach((child, offset) => {
    if (child.type.name === NOTEBOOK_BLOCK) {
      if (offset === pos) {
        result = index;
      }
      index += 1;
    }
  });
  return result;
}

/**
 * Node view for an embedded block: a {@link NotebookBlockCard} showing the
 * block's source above its live result (the engine-reduced output, looked up
 * positionally from {@link useCellOutput}).
 *
 * In a read-only document, a cell without a title, frame, or pinned time
 * bounds renders only its output. A cell with any of those attributes keeps
 * the card so readers can see the title or query context. Every cell in an
 * editable document keeps the card for its source editor and controls.
 *
 * In an editable document (a
 * {@link useNotebookEdit} handle in context) the source editor is live, but the
 * cell runs *explicitly*: edits are mirrored to the node's `source` attribute
 * (the saved body) on a debounce so they persist, while the engine renders the
 * `ranSource` attribute (the last-run body). Running — {@link runNow}, fired by
 * the card's run button, Cmd/Ctrl+Enter, or blur — promotes the live source to
 * `ranSource` so the result updates; until then the cell is `stale`. A freshly
 * inserted block focuses its editor on mount.
 */
export function NotebookBlockNodeView(props: NodeViewProps) {
  const source = String(props.node.attrs.source ?? '');
  const ranSource = String(props.node.attrs.ranSource ?? props.node.attrs.source ?? '');
  const lang = cellLang(props.node.attrs.lang);
  const edit = useNotebookEdit();
  const editable = edit !== null;
  const doc = useSourceDoc(source);
  const output = useCellOutput(blockIndexAt(props));

  // Schema-aware completions for the source editor, scoped to the cell's frame
  // (its fence metadata) so a frame-bound cell completes against the frame's view
  // scalars/CSEs, not just physical columns. Stable per cell so the editor
  // doesn't re-register its provider as the cell re-reduces. SQL cells don't get
  // this JSON-path completer yet (schema-aware SQL completion is a follow-up).
  const frame = attrString(props.node.attrs.frame);
  const title = attrString(props.node.attrs.title);
  const from = attrString(props.node.attrs.from);
  const to = attrString(props.node.attrs.to);
  const inline =
    !editable &&
    title === undefined &&
    frame === undefined &&
    from === undefined &&
    to === undefined;
  const completionSource = useMemo(
    () => (lang === 'block' ? edit?.getCompletionSource?.(frame) : undefined),
    [lang, edit, frame],
  );

  // Focus the source editor on mount only for a block the user just inserted
  // (signalled by the creating extension), placing the cursor inside the
  // prefill's empty inner block.
  const [created] = useState(() => editable && consumeBlockCreated());
  const focusGeneration = created ? 1 : undefined;
  const cursorOffset = created ? prefillCursorOffset(source) : undefined;

  const updateAttributesRef = useRef(props.updateAttributes);
  useEffect(() => {
    updateAttributesRef.current = props.updateAttributes;
  });

  // Latest saved body, read by the (stable) flush so it can skip a no-op write.
  const sourceRef = useRef(source);
  useEffect(() => {
    sourceRef.current = source;
  });

  // The live source, read reactively from the Yjs doc so the run button and the
  // output's staleness update as the user types.
  const subscribeSource = useCallback(
    (onStoreChange: () => void) => {
      const ytext = doc.getText('root');
      ytext.observe(onStoreChange);
      return () => ytext.unobserve(onStoreChange);
    },
    [doc],
  );
  const liveSource = useSyncExternalStore(subscribeSource, () => doc.getText('root').toString());
  const stale = editable && liveSource !== ranSource;

  // Editable: mirror source-editor changes onto the node's `source` (the saved
  // body) on a debounce so edits persist — but *not* onto `ranSource`, so the
  // cell doesn't re-run while typing.
  const mirrorTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Promote the live source-editor text onto the node `source` now, cancelling any
  // pending debounce. Stable across renders (reads the latest saved body via a
  // ref) so it registers once; a no-op when the buffer already matches the attr.
  // The host calls this for every cell before folding in an external change, so a
  // same-cell agent/user collision resolves through the three-way merge (user
  // wins) instead of the external `source` silently overwriting the live buffer.
  const flushMirror = useCallback(() => {
    if (mirrorTimerRef.current) {
      clearTimeout(mirrorTimerRef.current);
      mirrorTimerRef.current = undefined;
    }
    const text = doc.getText('root').toString();
    if (text !== sourceRef.current) {
      updateAttributesRef.current({ source: text });
    }
  }, [doc]);

  // A pending mirror is flushed on teardown so the last edits aren't lost (saved,
  // still not run).
  useEffect(() => {
    if (!editable) {
      return;
    }
    const ytext = doc.getText('root');
    const handler = () => {
      if (mirrorTimerRef.current) {
        clearTimeout(mirrorTimerRef.current);
      }
      mirrorTimerRef.current = setTimeout(flushMirror, SAVE_MIRROR_DEBOUNCE_MS);
    };
    ytext.observe(handler);
    return () => {
      ytext.unobserve(handler);
      flushMirror();
    };
  }, [editable, doc, flushMirror]);

  // Register the flush so the host can promote unsaved edits before an external
  // merge.
  const registerCellFlush = edit?.registerCellFlush;
  useEffect(() => {
    if (!editable || !registerCellFlush) {
      return;
    }
    return registerCellFlush(flushMirror);
  }, [editable, registerCellFlush, flushMirror]);

  // Run the cell: promote the live source to `ranSource` (and `source`, so the
  // saved body is current too) so the engine re-reduces it. A no-op when there
  // are no unrun edits, so blur/Cmd-Enter don't churn the document needlessly.
  const runNow = useCallback(() => {
    const text = doc.getText('root').toString();
    const lastRun = String(props.node.attrs.ranSource ?? props.node.attrs.source ?? '');
    if (text === lastRun) {
      return;
    }
    updateAttributesRef.current({ source: text, ranSource: text });
  }, [doc, props.node.attrs.ranSource, props.node.attrs.source]);

  // Header edits apply immediately (they're discrete picker/title actions, not
  // the gated source editor): writing the fence metadata re-serializes and
  // re-renders the cell against the new binding right away.
  const onChangeTitle = useCallback((next: string) => {
    updateAttributesRef.current({ title: next || null });
  }, []);
  const onChangeFrame = useCallback((next: string | null) => {
    updateAttributesRef.current({ frame: next });
  }, []);
  const onChangeTimerange = useCallback((next: { from: string; to: string } | null) => {
    updateAttributesRef.current(next ? { from: next.from, to: next.to } : { from: null, to: null });
  }, []);

  // Backspace in an empty cell removes the block and returns the cursor to the
  // prose where it was.
  const onBackspaceEmpty = () => {
    const pos = props.getPos();
    props.deleteNode();
    props.editor.commands.focus(pos);
  };

  // Arrow keys at the cell's edges move into the prose just before/after it.
  const onArrowOutOfTop = () => {
    const pos = props.getPos();
    if (pos !== undefined) {
      props.editor.chain().focus().setTextSelection(pos).run();
    }
  };
  const onArrowOutOfBottom = () => {
    const pos = props.getPos();
    if (pos !== undefined) {
      props.editor
        .chain()
        .focus()
        .setTextSelection(pos + props.node.nodeSize)
        .run();
    }
  };

  // Undo, once the cell's own edits are exhausted, undoes the cell's creation.
  const onUndoBeyondStart = () => {
    props.editor.chain().undo().focus().run();
  };

  if (inline) {
    return (
      <NodeViewWrapper>
        <Box contentEditable={false} my="md" {...{ [PROSE_ISLAND_ATTR]: '' }}>
          {output}
        </Box>
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper>
      <NotebookBlockCard
        doc={doc}
        lang={lang}
        title={title}
        frame={frame}
        readOnly={!editable}
        stale={stale}
        completionSource={completionSource}
        focusGeneration={focusGeneration}
        initialCursorOffset={cursorOffset}
        onRun={editable ? runNow : undefined}
        onChangeTitle={editable ? onChangeTitle : undefined}
        frameControl={
          editable ? <CellFramePicker frame={frame} onChange={onChangeFrame} /> : undefined
        }
        // Shown in both modes: the window is what produced the result, so a
        // reader needs it even when they can't change it. Read-only it is the
        // same chip without affordances.
        timeControl={
          <CellTimerangePicker
            frame={frame}
            from={from}
            to={to}
            readOnly={!editable}
            onChange={onChangeTimerange}
          />
        }
        onBackspaceEmpty={editable ? onBackspaceEmpty : undefined}
        onArrowOutOfTop={editable ? onArrowOutOfTop : undefined}
        onArrowOutOfBottom={editable ? onArrowOutOfBottom : undefined}
        onUndoBeyondStart={editable ? onUndoBeyondStart : undefined}
      >
        {output}
      </NotebookBlockCard>
    </NodeViewWrapper>
  );
}
