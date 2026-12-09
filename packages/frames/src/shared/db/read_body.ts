import type { NodeRead } from '@noemata/sql/node_read.ts';
import {
  isQueryNode,
  levelContextIn,
  q,
  QueryGroupByClauseNode,
  type QueryNode,
} from '@noemata/sql/query_node.ts';
import { QueryListNode } from '@noemata/sql/query_list_node.ts';
import { QuerySlotNode } from '@noemata/sql/query_slot_node.ts';

/**
 * The body of `read`'s node with each node in it read in `read`'s
 * environment and wrapped to read the same outside it (see
 * `NodeRead.wrapped`). A list slot contributes its value's elements, a
 * `GROUP BY` clause reads as a clause of its read elements, and a
 * field that reads as absent is left out. A select's or set operation's level
 * context is its value in the environment.
 */
export function readBody<N extends QueryNode>(read: NodeRead<N>): N['body'] {
  const { node } = read;
  const body = node.body as Readonly<Record<string, unknown>>;
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    const field =
      key === 'context' && (node.kind === 'select' || node.kind === 'set_operation')
        ? levelContextIn(node, read.environment)
        : readValue(read, value);
    if (field !== undefined) {
      fields[key] = field;
    }
  }
  // Each field keeps its type: a node reads as a node of its position.
  return fields as N['body'];
}

/** `value`, a value held in `read`'s body, with its nodes read and wrapped; see {@link readBody}. */
function readValue(read: NodeRead, value: unknown): unknown {
  if (QueryGroupByClauseNode.is(value)) {
    // A clause that lists nodes reads as a clause of its read elements, as a list field does.
    return q.uncached.groupBy(read.readList(value.body).map((element) => element.wrapped()));
  }
  if (isQueryNode(value)) {
    // A list field that is a list slot reads as its value's elements.
    if (
      QuerySlotNode.is(value) &&
      QueryListNode.elementsOf(read.environment.resolve(value)?.value) !== undefined
    ) {
      return read.readList([value]).map((element) => element.wrapped());
    }
    return read.read(value)?.wrapped();
  }
  if (Array.isArray(value)) {
    return value.some(isQueryNode)
      ? read.readList(value as readonly QueryNode[]).map((element) => element.wrapped())
      : value;
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const fields: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    const field = readValue(read, inner);
    if (field !== undefined) {
      fields[key] = field;
    }
  }
  return fields;
}
