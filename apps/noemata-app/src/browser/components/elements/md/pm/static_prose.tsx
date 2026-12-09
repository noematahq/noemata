import { createElement, useMemo } from 'react';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { renderToReactElement } from '@tiptap/static-renderer/pm/react';
import { NOTEBOOK_BLOCK } from './constants.ts';
import { extensions, mdSchema } from './extensions.ts';
import { headingIds } from './heading_ids.ts';
import { parseMarkdownToDoc } from './parse.ts';

type StaticRenderOptions = NonNullable<Parameters<typeof renderToReactElement>[0]['options']>;
type NodeRenderer = NonNullable<StaticRenderOptions['nodeMapping']>[string];

/**
 * The static renderer copies a node's HTML attributes onto the React element
 * verbatim (only `class` and `style` are translated), so table cells'
 * `colspan`/`rowspan` reach React under their DOM-lowercase names and trip its
 * "Invalid DOM property" warning — React wants `colSpan`/`rowSpan`. The live
 * editor renders to real DOM where the lowercase names are correct, so the
 * rename belongs here, on the React path only. Alignment already arrives as a
 * parsed `text-align` style and needs no fixup; `colwidth` lives on the table's
 * `<colgroup>`, not the cell.
 */
function tableCellProps(node: { attrs?: Record<string, unknown> }) {
  const attrs = node.attrs ?? {};
  const align = typeof attrs.align === 'string' ? attrs.align : undefined;
  return {
    colSpan: typeof attrs.colspan === 'number' ? attrs.colspan : undefined,
    rowSpan: typeof attrs.rowspan === 'number' ? attrs.rowspan : undefined,
    style: align ? { textAlign: align as 'left' | 'center' | 'right' } : undefined,
  };
}

const renderTableCell: NodeRenderer = ({ node, children }) =>
  createElement('td', tableCellProps(node), children);

const renderTableHeader: NodeRenderer = ({ node, children }) =>
  createElement('th', tableCellProps(node), children);

/**
 * A cell renders as nothing here. This path has no node views, so a cell has no
 * result to show — and the default renderer would copy the node's attrs
 * (`source`, `ranSource`, `frame`, …) onto a DOM element, which React rejects as
 * unknown props. A document with cells reaches this renderer as the Suspense
 * fallback while the editor chunk loads, so it must degrade to the prose alone
 * rather than warn.
 */
const renderNotebookBlock: NodeRenderer = () => null;

const nodeMapping: StaticRenderOptions['nodeMapping'] = {
  tableCell: renderTableCell,
  tableHeader: renderTableHeader,
  [NOTEBOOK_BLOCK]: renderNotebookBlock,
};

/**
 * Returns {@link nodeMapping} with a heading renderer that sets the anchor ID
 * assigned by {@link headingIds}. The renderer receives nodes from `doc`, so
 * node identity maps each heading to its ID.
 */
function anchoredNodeMapping(doc: ProseMirrorNode): StaticRenderOptions['nodeMapping'] {
  const ids = new Map(headingIds(doc).map(({ node, id }) => [node, id]));
  const renderHeading: NodeRenderer = ({ node, children }) =>
    createElement(`h${String(node.attrs.level)}`, { id: ids.get(node) }, children);
  return { ...nodeMapping, heading: renderHeading };
}

/**
 * Render a Markdown document's prose to React via TipTap's static renderer — no
 * editor instance, no node views. Used for a document with no cells, and as the
 * fallback while its cells load. When `cells` is `false`, `block` and `sql`
 * fences render as code blocks. When `anchors` is `true`, headings get the ids
 * {@link headingIds} assigns.
 */
export function StaticProse({
  text,
  cells,
  anchors,
}: {
  text: string;
  cells: boolean;
  anchors: boolean;
}) {
  const content = useMemo(() => parseMarkdownToDoc(mdSchema, text, { cells }), [text, cells]);
  const mapping = useMemo(
    () => (anchors ? anchoredNodeMapping(content) : nodeMapping),
    [anchors, content],
  );
  return <>{renderToReactElement({ content, extensions, options: { nodeMapping: mapping } })}</>;
}
