import type { FileChangeSize } from './file_change_row.tsx';

/**
 * Width of one indent level: a chevron and the gap after it, so a row's
 * chevron sits under the icon of its parent row.
 */
function indentStep(size: FileChangeSize): string {
  return `(var(--chakra-sizes-4) + var(--chakra-spacing-${size}))`;
}

/** Indent of a row's header at `depth`, after the checkbox column. */
export function treeIndent(depth: number, size: FileChangeSize): string {
  return `calc(${depth} * ${indentStep(size)})`;
}

/**
 * Distance from a row's start edge to its header at `depth`: the padding, the
 * checkbox column, and the indent.
 */
export function treeContentStart(depth: number, size: FileChangeSize): string {
  return `calc(var(--chakra-spacing-${size}) + var(--chakra-sizes-4) + var(--chakra-spacing-${size}) + ${depth} * ${indentStep(size)})`;
}
