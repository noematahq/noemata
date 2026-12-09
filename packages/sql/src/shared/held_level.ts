import { QueryInvocationNode } from './query_invocation_node.ts';
import { QueryNodeBase } from './query_node_base.ts';
import type { QuerySyntax } from './query_syntax.ts';

/**
 * The highest level of an interning table that stores a node or a syntax in
 * `value`, or 0 when `value` holds none. It reads through arrays, plain
 * objects and uncached nodes, and stops at an interned node, whose table
 * level bounds the levels below it. A text leaf counts the table of its
 * syntax, and an uncached invocation its prepared body and its arguments.
 */
export function heldLevel(value: unknown): number {
  if (typeof value !== 'object' || value === null) {
    return 0;
  }
  let level = 0;
  if (value instanceof QueryNodeBase) {
    if (value.kind === 'syntax') {
      return (value.body as { syntax: QuerySyntax }).syntax.table?.level ?? 0;
    }
    level = QueryNodeBase.internedLevel(value);
    if (level !== 0) {
      return level;
    }
    return QueryInvocationNode.is(value)
      ? Math.max(heldLevel(value.prepared), heldLevel(value.arguments))
      : heldLevel(value.body);
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      level = Math.max(level, heldLevel(value[index]));
    }
    return level;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype === Object.prototype || prototype === null) {
    for (const key in value) {
      if (Object.hasOwn(value, key)) {
        level = Math.max(level, heldLevel((value as Record<string, unknown>)[key]));
      }
    }
  }
  return level;
}
