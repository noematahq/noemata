import { of } from 'rxjs';
import { isExpression } from '@noemata/frames-schema/blocks/expression.ts';
import { isBlock } from '@noemata/frames/shared/blocks/runtime/node.ts';
import { block } from '@noemata/frames-schema/blocks/block.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { type ElementMd } from '@noemata/frames/shared/blocks/nodes/blocks/md/md_element.ts';
import {
  DEFAULT_MD_SIZE,
  type BlockMdInput,
  type BlockMdProps,
} from '@noemata/frames-schema/blocks/nodes/blocks/md/md_schema.ts';
import type { ContextExtend } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_extend_schema.ts';
import { FrameResolverContext, RootFrameContext } from '../../../runtime/db_runtime_context.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useOptionalContext } from '../../../runtime/hooks/use_context.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import type { ReadableContext } from '../../../runtime/context/readable_context.ts';
import { elementResult, type Reducer } from '../../../runtime/reducer.ts';
import { usePublishContext } from '../context/use_extended_values.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { withTemplateRegistry } from '../../../../templates/template_registry.ts';
import { NotebookCellDocument } from '../../../../document/source_document.ts';
import { BlockSourceDocument } from './block_source_document.ts';
import type { FenceValue } from './fence_meta.ts';
import { cellRenderKey, markdownCells, type NotebookCell } from './markdown_cells.ts';
import { readMarkdownFile } from './read_markdown_file.ts';
import { useNotebookCellScope, type NotebookCellScope } from './use_notebook_cell_scope.ts';
import { useResolvedFrameLinks } from './use_frame_links.ts';

const NO_EXTEND: ContextExtend = {};

/** A fence attribute as a string, or undefined when unset or a boolean flag. */
function metaString(value: FenceValue | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/**
 * Wrap a cell's body block in the `@block/context` its fence metadata describes —
 * binding the referenced `frame` and pinning the `from`/`to` window — so the body
 * stays just the inner `@block/*` while the cell still renders against a frame's
 * scope. Returns the body unchanged when the fence carries no frame/time window.
 *
 * A fence's `frame` is the **frame id** as it appears in the URL (the
 * cell frame picker writes `frameEntryFrameId`, the completion source resolves
 * it verbatim), so it binds as `{ instance_id }` — the route form would
 * re-encode an already-encoded segment.
 *
 * The fence bindings it reads are the `RENDER_FENCE_ATTRS` set — keep that list
 * (in `markdown_cells.ts`) in sync when adding a binding here, since the per-cell
 * memo key and the editor's run-body change gate both derive from it.
 */
export function applyFenceContext(body: Block, meta: Record<string, FenceValue>): Block {
  const frame = metaString(meta.frame);
  const from = metaString(meta.from);
  const to = metaString(meta.to);
  if (!frame && !from) {
    return body;
  }
  return block('@block/context', {
    ...(frame && { frame: { frame_id: frame } }),
    ...(from && { timerange: { from, ...(to && { to }) } }),
    block: body,
  });
}

/**
 * The block reduced for one ```sql fence: a `@block/table` over the fence's SQL,
 * wrapped in the `@block/context` its metadata describes (so the query resolves
 * against the bound frame's tables and pinned time window). An empty query
 * reduces to a small `@block/md` so the cell shows a hint rather than an error.
 */
function sqlCellBlock(cell: NotebookCell): Block {
  const sql = cell.source.trim();
  if (!sql) {
    return { '@block/md': '**Empty SQL** — write a query to render a table.' };
  }
  // Tagged `{ query }` (not `@expr/query`) so the table composes it as a
  // sub-query and paginates DB-side — a `sql` fence over a large table then
  // fetches only the visible page instead of materialising every row.
  return applyFenceContext({ '@block/table': { from: { query: sql }, height: 'auto' } }, cell.meta);
}

/**
 * Reduces one ```block fence to its JSON body and applies the context in its
 * metadata. When `path` is set, relative template refs, file paths, and frame
 * ids resolve against that file's directory. Invalid source becomes an
 * `@block/md` error in place of the cell result.
 */
function blockCellBlock(cell: NotebookCell, path: string | null): Block {
  let document: BlockSourceDocument | NotebookCellDocument;
  try {
    document =
      path === null
        ? BlockSourceDocument.fromText(cell.source)
        : NotebookCellDocument.fromText(cell.source, { path });
  } catch (error) {
    // An empty source has no message worth showing; a path that cannot resolve does.
    const detail = error instanceof TypeError ? `: ${error.message}` : '';
    return { '@block/md': `**Invalid block** — empty or unparseable source${detail}.` };
  }
  const syntaxError = document.syntaxError();
  if (syntaxError !== null) {
    return { '@block/md': `**Invalid block** — invalid JSON: ${syntaxError.detail}` };
  }
  const parsed = document.document;
  if (!isBlock(parsed)) {
    return { '@block/md': '**Invalid block** — expected a single `@block/…` definition.' };
  }
  // `isBlock` narrows to the structural `AbstractBlock`; it is a `Block` here.
  return applyFenceContext(parsed as Block, cell.meta);
}

/**
 * The block reduced for one cell fence, dispatched on its language and deferred
 * until the reader scrolls to it.
 *
 * `@block/lazy` sits outside the fence's `@block/context`, so an offscreen cell
 * resolves neither its frame nor its query — a long notebook loads the cells in
 * view rather than every cell at once. The prose between fences is untouched:
 * it is `@element/md`'s own `text`, and only cells become `children`.
 *
 * `scope` supplies the file used to resolve relative references and the
 * registry for templates referenced by a saved notebook's cells.
 *
 * Like the `@block/context` beneath it, this wrapper is injected at reduce time
 * and has no authored source, so it stays invisible to the cell's source editor
 * (which reads the fence text), to inspect (it registers no boundary), and to
 * copy-block (which captures authored fragments).
 */
export function cellBlock(cell: NotebookCell, scope: NotebookCellScope): Block {
  const body = cell.lang === 'sql' ? sqlCellBlock(cell) : blockCellBlock(cell, scope.path);
  const scoped =
    scope.templateRegistry === null ? body : withTemplateRegistry(body, scope.templateRegistry);
  return { '@block/lazy': { block: scoped } };
}

/**
 * Reducer for `@block/md`. Reduces to a single `@element/md` carrying the full
 * Markdown text plus, when the document embeds top-level ```block / ```sql
 * fences, the reduced block for each fence (in document order) as `children`.
 * The app renders the prose via TipTap and slots each child into its fence's
 * node view; a document with no fences carries no children and renders as plain
 * prose.
 *
 * A `file` input reads a workspace Markdown file and updates when the file
 * changes. Cells resolve relative references against the Markdown file.
 *
 * Literal text and `file` inputs render cells. Text from an expression can hold
 * telemetry, so its cell fences render as code.
 *
 * `extend` supplies context bindings for the Markdown's cells and `frame:`
 * links, using the same format as `@block/context`. `text` and `size` read the
 * surrounding context.
 *
 * The text is carried whole — including any leading YAML frontmatter. Stripping
 * frontmatter is a read-mode rendering concern (so a future edit mode can keep
 * it visible), handled by the `@element/md` component, not here. Frontmatter has
 * no top-level cell fences, so the `children` set is unaffected by it.
 */
const reducer: Reducer<BlockMdInput> = {
  reduce(props) {
    const input: BlockMdProps =
      typeof props === 'string' || isExpression(props) ? { text: props } : props;
    const file = 'file' in input ? input.file : null;
    const cells = !('text' in input && isExpression(input.text));

    const [frameResolver, rootFrame] = useAsyncValue([
      useOptionalContext(FrameResolverContext),
      useOptionalContext(RootFrameContext),
    ]);
    const fileText$ = useMemo(
      () =>
        file === null
          ? of(undefined)
          : readMarkdownFile({ frameResolver, rootFrame }, file).pipe(abortableShareReplay()),
      [frameResolver, rootFrame, file],
    );

    const [authoredText, fileText, resolvedSize] = useAsyncValue([
      useExpressionValue<string>('text' in input ? input.text : undefined),
      useObservable(fileText$),
      useExpressionValue<Size>(input.size),
    ]);
    const text = authoredText ?? fileText;
    const size = resolvedSize ?? DEFAULT_MD_SIZE;

    const surrounding = useReadableContext();
    const published = usePublishContext(input.extend ?? NO_EXTEND);
    const context = input.extend === undefined ? null : published;
    const element = useMarkdownElement(text ?? '', {
      size,
      cells,
      scope: useNotebookCellScope(file),
      context: context ?? surrounding,
    });
    return elementResult(element, context ?? undefined);
  },
};

export default reducer;

/** How {@link useMarkdownElement} renders Markdown text. */
export interface MarkdownElementOptions {
  size: Size;
  /**
   * Whether top-level `block` and `sql` fences render as cells. Pass `true`
   * only for authored text: a cell runs its query or renders its block for
   * every viewer.
   */
  cells: boolean;
  scope: NotebookCellScope;
  /** The context that `frame:` link placeholders read. */
  context: ReadableContext;
}

/**
 * The `@element/md` for `text`: the full Markdown text plus, when `cells` is
 * true, the reduced block for each top-level cell fence as `children`. Each
 * prose `frame:` link target is resolved to a frame id (see
 * {@link useResolvedFrameLinks}).
 *
 * Reduced cell blocks are cached by content across reduces (stable per
 * caller). A cell keeps the same block identity until its own source or
 * binding changes, so the engine's shallow prop compare skips unchanged
 * cells: running or editing one cell re-resolves only that cell, not every
 * cell in the document. `cellBlock` is a pure function of the cell and its
 * scope, so reuse is sound within one scope.
 */
export function useMarkdownElement(
  text: string,
  { size, cells, scope, context }: MarkdownElementOptions,
): ElementMd {
  const cache = useMemo(() => new Map<string, Block>(), [scope]);
  const linked = useResolvedFrameLinks(text, context);

  return useMemo<ElementMd>(() => {
    if (!cells) {
      return { '@element/md': { text: linked, size, cells } };
    }
    const next = new Map<string, Block>();
    const children = markdownCells(text).map((cell) => {
      const key = cellRenderKey(cell.lang, cell.source, cell.meta);
      const reduced = next.get(key) ?? cache.get(key) ?? cellBlock(cell, scope);
      next.set(key, reduced);
      return reduced;
    });
    // Replace the cache with this reduce's set, dropping blocks for removed cells.
    cache.clear();
    for (const [key, reduced] of next) {
      cache.set(key, reduced);
    }
    return {
      '@element/md': { text: linked, size, cells, ...(children.length > 0 && { children }) },
    };
  }, [text, linked, size, cells, scope, cache]);
}
