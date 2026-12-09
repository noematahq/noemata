import { parseTree, type Node } from 'jsonc-parser';
import type { EditorRevealTarget } from './reveal_target.ts';

/**
 * Returns the 1-based line and column of the value that `pointer` names in
 * the JSON `text`, or `null` when the text does not parse or the pointer does
 * not resolve. Validation pointers join keys with `/` without the RFC 6901
 * escapes, so a key such as `@block/table` spans two segments. A segment that
 * matches no key is joined with the following segments until one matches.
 */
export function jsonPointerTarget(text: string, pointer: string): EditorRevealTarget | null {
  const root = parseTree(text);
  if (root === undefined) {
    return null;
  }
  const segments = pointer.split('/').slice(1);
  let node: Node = root;
  for (let index = 0; index < segments.length;) {
    const match = childOf(node, segments, index);
    if (match === null) {
      return null;
    }
    node = match.node;
    index = match.next;
  }
  return positionOf(text, node.offset);
}

/**
 * Returns the child of `node` that the segments from `index` name, with the
 * index of the segment after the match.
 */
function childOf(
  node: Node,
  segments: readonly string[],
  index: number,
): { node: Node; next: number } | null {
  if (node.type === 'array') {
    const position = Number(segments[index]);
    const child = Number.isInteger(position) ? node.children?.[position] : undefined;
    return child === undefined ? null : { node: child, next: index + 1 };
  }
  if (node.type !== 'object') {
    return null;
  }
  for (let end = index + 1; end <= segments.length; end++) {
    const key = segments.slice(index, end).join('/');
    const property = node.children?.find((child) => child.children?.[0]?.value === key);
    const value = property?.children?.[1];
    if (value !== undefined) {
      return { node: value, next: end };
    }
  }
  return null;
}

function positionOf(text: string, offset: number): EditorRevealTarget {
  let line = 1;
  let lineStart = 0;
  for (let index = 0; index < offset; index++) {
    if (text.charCodeAt(index) === 10) {
      line++;
      lineStart = index + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}
