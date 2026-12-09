import type { SnapshotNode } from '../../runtime/snapshot.ts';

function isSnapshotNode(value: unknown): value is SnapshotNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Partial<SnapshotNode>).type === 'string' &&
    'props' in value
  );
}

/**
 * Finds the first node of `type` by recursively searching the snapshot's
 * object values, or returns `undefined` when no node matches.
 */
export function findSnapshotNode(root: unknown, type: string): SnapshotNode | undefined {
  if (root === null || typeof root !== 'object') {
    return undefined;
  }
  if (isSnapshotNode(root) && root.type === type) {
    return root;
  }
  for (const child of Object.values(root)) {
    const found = findSnapshotNode(child, type);
    if (found) {
      return found;
    }
  }
  return undefined;
}
