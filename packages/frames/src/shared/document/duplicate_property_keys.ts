import type { Node as JsoncNode } from 'jsonc-parser';

/**
 * Keys that an object node declares more than once, in source order. A parsed
 * object keeps only the last value for each of these keys.
 */
export function duplicatePropertyKeys(node: JsoncNode): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const property of node.children ?? []) {
    const key = property.children?.[0]?.value;
    if (typeof key !== 'string') {
      continue;
    }
    if (seen.has(key)) {
      duplicates.add(key);
    }
    seen.add(key);
  }
  return [...duplicates];
}
