import type { Snapshot, SnapshotNode } from '../../runtime/snapshot.ts';

/** Depth-first collect of every `@element/text` node's `text` prop. */
export function textsOf(snapshot: Snapshot): unknown[] {
  const texts: unknown[] = [];
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') {
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    const node = value as SnapshotNode;
    if (typeof node.type === 'string') {
      if (node.type === '@element/text') {
        texts.push(node.props?.text);
      }
      if (node.props && 'children' in node.props) {
        visit((node.props as { children: unknown }).children);
      }
      return;
    }
    Object.values(value as Record<string, unknown>).forEach(visit);
  };
  visit(snapshot.root);
  return texts;
}
