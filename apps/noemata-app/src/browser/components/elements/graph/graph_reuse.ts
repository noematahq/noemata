import type { Edge as RFEdge, Node as RFNode } from '@xyflow/react';

function shallowEqual(a: object, b: object): boolean {
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => left[key] === right[key]);
}

/**
 * `next` with every element replaced by its counterpart in `prev` (matched by
 * id) when `same` finds them equal, and `prev` itself when nothing changed. A
 * refresh that only changes some values then renders only those elements.
 */
export function reuseUnchanged<T extends { id: string }>(
  prev: T[],
  next: T[],
  same: (a: T, b: T) => boolean,
): T[] {
  const before = new Map(prev.map((item) => [item.id, item]));
  const merged = next.map((item) => {
    const old = before.get(item.id);
    return old !== undefined && same(old, item) ? old : item;
  });
  return merged.length === prev.length && merged.every((item, i) => item === prev[i])
    ? prev
    : merged;
}

export function sameNode(a: RFNode, b: RFNode): boolean {
  return (
    a.type === b.type &&
    a.position.x === b.position.x &&
    a.position.y === b.position.y &&
    a.sourcePosition === b.sourcePosition &&
    a.targetPosition === b.targetPosition &&
    shallowEqual(a.data, b.data)
  );
}

export function sameEdge(a: RFEdge, b: RFEdge): boolean {
  const markersEqual =
    typeof a.markerEnd === 'object' && typeof b.markerEnd === 'object'
      ? shallowEqual(a.markerEnd, b.markerEnd)
      : a.markerEnd === b.markerEnd;
  return (
    a.source === b.source &&
    a.target === b.target &&
    a.type === b.type &&
    markersEqual &&
    shallowEqual(a.data ?? {}, b.data ?? {})
  );
}
