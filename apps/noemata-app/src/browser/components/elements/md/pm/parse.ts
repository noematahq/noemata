import MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';
import type { Node as ProseMirrorNode, Schema } from '@tiptap/pm/model';
import { defaultMarkdownParser, MarkdownParser, type ParseSpec } from 'prosemirror-markdown';
import { cellFenceLang } from '@noemata/frames/shared/blocks/nodes/blocks/md/markdown_cells.ts';
import { parseFenceMeta } from '@noemata/frames/shared/blocks/nodes/blocks/md/fence_meta.ts';
import { NOTEBOOK_BLOCK } from './constants.ts';

/**
 * Retype top-level ```block / ```sql fences to the `notebook_block` token so the
 * parser maps them to the embedded-cell node instead of a code block. Other
 * fences (json, …) stay code blocks; a nested cell fence (in a list/quote) stays
 * prose, matching what `@block/md` reduces to children.
 */
function notebookBlockPlugin(md: MarkdownIt): void {
  md.core.ruler.push(NOTEBOOK_BLOCK, (state) => {
    for (const token of state.tokens) {
      if (token.type === 'fence' && token.level === 0 && cellFenceLang(token.info) !== null) {
        token.type = NOTEBOOK_BLOCK;
      }
    }
    return true;
  });
}

/**
 * markdown-it emits a bare `inline` token for each table cell, but TipTap's
 * `tableCell`/`tableHeader` nodes require block content (`block+`). Wrap each
 * cell's inline run in `paragraph_open`/`paragraph_close` so the cell holds a
 * paragraph, matching the schema. `prose_styles` zeroes the cell paragraph's
 * margin so it renders flush.
 */
function wrapTableCellsInParagraphs(md: MarkdownIt): void {
  md.core.ruler.after('block', 'noemata_table_cell_paragraphs', (state) => {
    const wrapped: Token[] = [];
    for (const token of state.tokens) {
      if (token.type === 'th_open' || token.type === 'td_open') {
        wrapped.push(token, new state.Token('paragraph_open', 'p', 1));
      } else if (token.type === 'th_close' || token.type === 'td_close') {
        wrapped.push(new state.Token('paragraph_close', 'p', -1), token);
      } else {
        wrapped.push(token);
      }
    }
    state.tokens = wrapped;
    return true;
  });
}

/** Parses CommonMark, strikethrough, and GFM tables without linkify or cell-fence parsing. */
const proseMarkdownIt = new MarkdownIt({ html: false, linkify: false }).use(
  wrapTableCellsInParagraphs,
);

/** Parses top-level cell fences as `notebook_block` nodes. */
const cellsMarkdownIt = new MarkdownIt({ html: false, linkify: false })
  .use(notebookBlockPlugin)
  .use(wrapTableCellsInParagraphs);

/** The text-align a markdown-it `th`/`td` token carries, mapped to TipTap's `align`. */
function cellAlign(token: Token): { align: string | null } {
  const align = /text-align:\s*(left|center|right)/.exec(token.attrGet('style') ?? '')?.[1];
  return { align: align ?? null };
}

/**
 * Token → node/mark mapping, reusing prosemirror-markdown's handlers renamed to
 * TipTap's camelCase node names, with `image` ignored (no image node) and the
 * ```block fence mapped to the `notebook_block` node.
 */
const base = defaultMarkdownParser.tokens;
const parserTokens: Record<string, ParseSpec> = {
  blockquote: { block: 'blockquote' },
  paragraph: { block: 'paragraph' },
  list_item: { block: 'listItem' },
  bullet_list: { block: 'bulletList' },
  ordered_list: { ...base.ordered_list, block: 'orderedList' },
  heading: { ...base.heading, block: 'heading' },
  code_block: { block: 'codeBlock', noCloseToken: true },
  fence: { ...base.fence, block: 'codeBlock', noCloseToken: true },
  hr: { node: 'horizontalRule' },
  image: { ignore: true },
  hardbreak: { node: 'hardBreak' },
  em: { mark: 'italic' },
  strong: { mark: 'bold' },
  s: { mark: 'strike' },
  link: { ...base.link, mark: 'link' },
  code_inline: { mark: 'code', noCloseToken: true },
  table: { block: 'table' },
  // No `thead`/`tbody` nodes in the table schema — the rows sit directly under
  // `table`, so pass these grouping tokens through without opening a node.
  thead: { ignore: true },
  tbody: { ignore: true },
  tr: { block: 'tableRow' },
  th: { block: 'tableHeader', getAttrs: cellAlign },
  td: { block: 'tableCell', getAttrs: cellAlign },
  [NOTEBOOK_BLOCK]: {
    node: NOTEBOOK_BLOCK,
    getAttrs: (token) => {
      const source = token.content.replace(/\n+$/, '');
      // On-disk source has been run, so seed `ranSource` to it — the cell renders
      // its saved output until the user edits and re-runs.
      return {
        source,
        ranSource: source,
        lang: cellFenceLang(token.info) ?? 'block',
        ...parseFenceMeta(token.info),
      };
    },
  },
};

/**
 * Parses Markdown into a ProseMirror document using the given schema. When
 * `cells` is `false`, `block` and `sql` fences parse as code blocks.
 */
export function parseMarkdownToDoc(
  schema: Schema,
  markdown: string,
  { cells }: { cells: boolean },
): ProseMirrorNode {
  const markdownIt = cells ? cellsMarkdownIt : proseMarkdownIt;
  const parsed = new MarkdownParser(schema, markdownIt, parserTokens).parse(markdown);
  if (!parsed) {
    throw new Error('Failed to parse Markdown');
  }
  return parsed;
}
