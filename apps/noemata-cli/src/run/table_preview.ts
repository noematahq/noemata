import type { Snapshot, SnapshotNode } from '@noemata/frames/shared/blocks/runtime/snapshot.ts';
import type { ElementPagination } from '@noemata/frames/shared/blocks/nodes/blocks/pagination/pagination_element.ts';
import { paginationLabel } from '@noemata/frames/shared/blocks/nodes/blocks/pagination/pagination_label.ts';

/** The rows a rendered table displayed, as the strings it displayed them as. */
export interface TablePreview {
  columns: string[];
  rows: string[][];
  /**
   * The displayed rows' position in a paginated result, such as `rows 1–10 of
   * 523` or `rows 1–10, more on the next page`; `null` when the table shows
   * every row.
   */
  pagination: string | null;
}

/**
 * The first table a render produced, read back as displayed text.
 *
 * Deliberately the *rendered* values rather than the raw result: what a column
 * shows is a product of the view's formats and the block's columns, so reading
 * the element is the only reading that matches what the frame would show. It is
 * also all the snapshot carries — cells are element nodes, not values.
 *
 * `null` when the render produced no table, which is the normal case for a
 * frame rendered as authored.
 */
export function extractTablePreview(snapshot: Snapshot): TablePreview | null {
  const table = findNode(snapshot.root, '@element/table');
  if (!table) {
    return null;
  }

  const children = (table.props as { children?: Record<string, unknown> } | undefined)?.children;
  const header = asNodes(children?.header).map(nodeText);
  const rows = asRows(children?.rows).map((row) => row.map(nodeText));
  const pagination = findNode(asNode(children?.pagination), '@element/pagination');
  const paginationProps = pagination?.props as ElementPagination['@element/pagination'] | undefined;

  return {
    columns: header,
    rows,
    pagination: paginationProps === undefined ? null : paginationSummary(paginationProps),
  };
}

/** The position of the displayed page, or `null` for a single page holding every row. */
function paginationSummary(props: ElementPagination['@element/pagination']): string | null {
  if (props.page === 0 && !props.hasNext) {
    return null;
  }
  const label = `rows ${paginationLabel(props)}`;
  return props.total === null && props.hasNext ? `${label}, more on the next page` : label;
}

/** Depth-first search for the first node of `type`, through props and arrays. */
function findNode(root: unknown, type: string): SnapshotNode | null {
  if (root === null || typeof root !== 'object') {
    return null;
  }
  if (Array.isArray(root)) {
    for (const item of root) {
      const found = findNode(item, type);
      if (found) {
        return found;
      }
    }
    return null;
  }
  if ((root as SnapshotNode).type === type) {
    return root as SnapshotNode;
  }
  for (const nested of Object.values(root)) {
    const found = findNode(nested, type);
    if (found) {
      return found;
    }
  }
  return null;
}

/**
 * Every `text` a node's subtree carries, joined. A cell is a block — a bare
 * text, a link wrapping one, a badge — so its displayed value is whatever text
 * it renders, wherever that sits.
 */
function nodeText(node: unknown): string {
  const parts: string[] = [];
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== 'object') {
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    const text = (value as { props?: { text?: unknown } }).props?.text;
    if (typeof text === 'string' && text.length > 0) {
      parts.push(text);
    }
    for (const nested of Object.values(value)) {
      visit(nested);
    }
  };
  visit(node);
  return parts.join(' ');
}

function asNode(value: unknown): SnapshotNode | null {
  return value !== null && typeof value === 'object' ? (value as SnapshotNode) : null;
}

function asNodes(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Body rows as ordered cell lists; each row is a record keyed by column. */
function asRows(value: unknown): unknown[][] {
  return asNodes(value).map((row) =>
    row !== null && typeof row === 'object' ? Object.values(row) : [],
  );
}
