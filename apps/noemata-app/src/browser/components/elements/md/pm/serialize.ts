import {
  defaultMarkdownSerializer,
  MarkdownSerializer,
  type MarkdownSerializerState,
} from 'prosemirror-markdown';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { serializeFenceMeta } from '@noemata/frames/shared/blocks/nodes/blocks/md/fence_meta.ts';
import {
  cellLang,
  cellRenderKey,
} from '@noemata/frames/shared/blocks/nodes/blocks/md/markdown_cells.ts';
import { attrString } from './attrs.ts';
import { NOTEBOOK_BLOCK } from './constants.ts';

const base = defaultMarkdownSerializer;

/** The GFM divider cell (`---`, `:---`, `---:`, `:---:`) for a cell's `align`. */
function alignDivider(align: unknown): string {
  switch (align) {
    case 'left':
      return ':---';
    case 'right':
      return '---:';
    case 'center':
      return ':---:';
    default:
      return '---';
  }
}

/**
 * Render a table cell to a single inline Markdown string. Cells hold block
 * content (paragraphs), but a GFM row is one line, so the cell's blocks are
 * serialized and flattened — newlines collapsed to spaces and pipes escaped so
 * they don't break the row. A table cell holds only prose, so the saved/run
 * serializer split doesn't apply; either renders it identically.
 */
function serializeCell(cell: ProseMirrorNode): string {
  const doc = cell.type.schema.topNodeType.create(null, cell.content);
  return savedSerializer.serialize(doc).replace(/\n+/g, ' ').replace(/\|/g, '\\|').trim();
}

/** Serialize a `table` node to a GFM pipe table, treating its first row as the header. */
function serializeTable(state: MarkdownSerializerState, node: ProseMirrorNode): void {
  if (node.childCount === 0) {
    state.closeBlock(node);
    return;
  }
  const writeRow = (row: ProseMirrorNode): void => {
    const cells: string[] = [];
    row.forEach((cell) => cells.push(serializeCell(cell)));
    state.write(`| ${cells.join(' | ')} |`);
    state.ensureNewLine();
  };
  const header = node.child(0);
  writeRow(header);
  const dividers: string[] = [];
  header.forEach((cell) => dividers.push(alignDivider(cell.attrs.align)));
  state.write(`| ${dividers.join(' | ')} |`);
  state.ensureNewLine();
  for (let i = 1; i < node.childCount; i += 1) {
    writeRow(node.child(i));
  }
  state.closeBlock(node);
}

/**
 * Build a serializer that emits an embedded cell fence from the source the given
 * `cellSource` picks — the live `source` (what's saved) or the last-run
 * `ranSource` (what the engine renders). Everything else is identical, so the
 * two bodies differ only in cell bodies and stay structurally aligned.
 *
 * prosemirror-markdown's default serializer is keyed by its own node/mark names,
 * so nodes whose attributes line up (paragraph, heading, blockquote, rule, hard
 * break, text, and the inline marks) are reused as-is under TipTap's camelCase
 * names. Lists and code blocks carry their data under different attributes and so
 * are reimplemented.
 */
function createSerializer(cellSource: (node: ProseMirrorNode) => string): MarkdownSerializer {
  return new MarkdownSerializer(
    {
      paragraph: base.nodes.paragraph,
      heading: base.nodes.heading,
      blockquote: base.nodes.blockquote,
      horizontalRule: base.nodes.horizontal_rule,
      hardBreak: base.nodes.hard_break,
      text: base.nodes.text,
      table: serializeTable,
      listItem: base.nodes.list_item,
      bulletList: (state, node) => {
        state.renderList(node, '  ', () => '- ');
      },
      orderedList: (state, node) => {
        const start = typeof node.attrs.start === 'number' ? node.attrs.start : 1;
        const maxWidth = String(start + node.childCount - 1).length;
        const space = state.repeat(' ', maxWidth + 2);
        state.renderList(node, space, (index) => {
          const numeral = String(start + index);
          return state.repeat(' ', maxWidth - numeral.length) + numeral + '. ';
        });
      },
      codeBlock: (state, node) => {
        const language = typeof node.attrs.language === 'string' ? node.attrs.language : '';
        state.write('```' + language + '\n');
        state.text(node.textContent, false);
        state.ensureNewLine();
        state.write('```');
        state.closeBlock(node);
      },
      [NOTEBOOK_BLOCK]: (state, node) => {
        const lang = cellLang(node.attrs.lang);
        const meta = serializeFenceMeta({
          title: attrString(node.attrs.title),
          frame: attrString(node.attrs.frame),
          from: attrString(node.attrs.from),
          to: attrString(node.attrs.to),
        });
        state.write('```' + lang + meta + '\n');
        state.text(cellSource(node), false);
        state.ensureNewLine();
        state.write('```');
        state.closeBlock(node);
      },
    },
    {
      bold: base.marks.strong,
      italic: base.marks.em,
      code: base.marks.code,
      link: base.marks.link,
      strike: { open: '~~', close: '~~', mixable: true, expelEnclosingWhitespace: true },
    },
  );
}

/** A cell's live `source` attribute as a string (the empty default otherwise). */
function liveSource(node: ProseMirrorNode): string {
  return typeof node.attrs.source === 'string' ? node.attrs.source : '';
}

/** A cell's run-body source: its last-run `ranSource`, falling back to live `source`. */
function runSource(node: ProseMirrorNode): string {
  return typeof node.attrs.ranSource === 'string' ? node.attrs.ranSource : liveSource(node);
}

/** The saved body: each cell's live `source` (what's persisted to disk). */
const savedSerializer = createSerializer(liveSource);

/** The run body: each cell's last-run `ranSource`, falling back to `source`. */
const runSerializer = createSerializer(runSource);

/**
 * Serialize a ProseMirror document to the Markdown that is saved — the inverse of
 * {@link parseMarkdownToDoc}, carrying each cell's live edits.
 */
export function serializeDocToMarkdown(doc: ProseMirrorNode): string {
  return savedSerializer.serialize(doc);
}

/**
 * Serialize a ProseMirror document to the Markdown the engine renders: identical
 * to {@link serializeDocToMarkdown} except each cell body is its last-run
 * `ranSource`, so unrun edits are saved (via the other serializer) without
 * re-running the cell.
 */
export function serializeDocToRunMarkdown(doc: ProseMirrorNode): string {
  return runSerializer.serialize(doc);
}

/** Record separator between cells — a control char that won't occur in a cell render key. */
const RECORD_SEP = String.fromCharCode(30);

/**
 * A cheap key over only what the engine reduces from a document: each cell's
 * {@link cellRenderKey} (its language, run-body source, and render-affecting fence
 * bindings), in document order. Prose between cells, unrun source edits, and the
 * cell title (display-only) are all excluded, so it stays stable across edits that
 * can't change any cell's result. {@link NotebookReader} gates the run-body
 * feedback on this, so prose typing never re-runs the engine reduce. Shares the
 * cell-identity key with the engine's per-cell memo, so the two can't disagree on
 * what counts as a cell change.
 */
export function serializeRunSignature(doc: ProseMirrorNode): string {
  const cells: string[] = [];
  doc.forEach((node) => {
    if (node.type.name !== NOTEBOOK_BLOCK) {
      return;
    }
    const attrs = node.attrs;
    cells.push(
      cellRenderKey(cellLang(attrs.lang), runSource(node), {
        frame: attrString(attrs.frame),
        from: attrString(attrs.from),
        to: attrString(attrs.to),
      }),
    );
  });
  return cells.join(RECORD_SEP);
}
