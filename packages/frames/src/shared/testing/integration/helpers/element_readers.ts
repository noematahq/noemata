import type { Snapshot, SnapshotNode } from '../../../blocks/runtime/snapshot.ts';
import { findOneByType } from './snapshot.ts';

/**
 * Helpers that read the render engine's *output* — the resolved element props
 * in a snapshot. Display blocks expose their data here; interactive blocks
 * expose state plus handler functions (which tests call, then re-settle).
 */

/** Raw props of the single element of `type`. Throws unless exactly one exists. */
export function elementProps(snapshot: Snapshot, type: string): Record<string, unknown> {
  const { props } = findOneByType(snapshot, type);
  if (!props) {
    throw new Error(`Element "${type}" resolved to null props`);
  }
  return props;
}

function cellText(node: SnapshotNode | undefined): string {
  if (!node || !node.props || node.props.text === undefined) {
    return '';
  }
  return String(node.props.text);
}

export interface TableView {
  header: string[];
  rows: string[][];
}

/**
 * Read a `@element/table` into a plain `{ header, rows }` of stringified cell
 * text. Cells are expected to be `@element/text`; non-text cells stringify to
 * empty. Detail/drawer state is read separately via {@link elementProps}.
 */
export function readTable(snapshot: Snapshot): TableView {
  const props = elementProps(snapshot, '@element/table');
  const children = props.children as
    { header?: SnapshotNode[]; rows?: Array<Record<string, SnapshotNode>> } | undefined;
  return {
    header: (children?.header ?? []).map(cellText),
    rows: (children?.rows ?? []).map((row) => Object.values(row).map(cellText)),
  };
}
