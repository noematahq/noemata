import type { Snapshot, SnapshotNode } from '../../../blocks/runtime/snapshot.ts';

/**
 * Depth-first collect of every snapshot node of a given element/block `type`.
 * Walks `props.children` whether it is a node, an array, or a keyed record —
 * mirroring how the snapshot builder nests children.
 */
export function findNodesByType(snapshot: Snapshot, type: string): SnapshotNode[] {
  const found: SnapshotNode[] = [];

  const visit = (value: unknown): void => {
    if (value === null || typeof value !== 'object') {
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        visit(item);
      }
      return;
    }
    if (isSnapshotNode(value)) {
      if (value.type === type) {
        found.push(value);
      }
      if (value.props && 'children' in value.props) {
        visit(value.props.children);
      }
      return;
    }
    for (const entry of Object.values(value as Record<string, unknown>)) {
      visit(entry);
    }
  };

  visit(snapshot.root);
  return found;
}

/** The single snapshot node of `type`; throws unless exactly one exists. */
export function findOneByType(snapshot: Snapshot, type: string): SnapshotNode {
  const nodes = findNodesByType(snapshot, type);
  if (nodes.length !== 1) {
    throw new Error(`Expected exactly one "${type}" node, found ${nodes.length}`);
  }
  return nodes[0];
}

function isSnapshotNode(value: object): value is SnapshotNode {
  return 'type' in value && typeof (value as { type: unknown }).type === 'string';
}
