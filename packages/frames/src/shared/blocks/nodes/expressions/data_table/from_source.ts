import { isQueryFragmentObject, type QueryFragmentObject } from '@noemata/sql/query_fragment.ts';
import type { QueryTableExpressionText } from '@noemata/sql/structured_query.ts';
import { isExpression } from '@noemata/frames-schema/blocks/expression.ts';
import {
  isTaggedQuery,
  type TaggedQuery,
} from '@noemata/frames-schema/blocks/nodes/expressions/query/tagged_query.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';

/** Classifies data-block `from` values as references, queries, expressions, or inline data. */
export type FromSource =
  | { kind: 'reference'; name: string }
  | { kind: 'query'; query: QueryFragmentObject }
  | { kind: 'tagged_query'; query: TaggedQuery }
  | { kind: 'expression'; expression: Expression }
  | { kind: 'data'; value: unknown };

/** Classify a block `from` value into a {@link FromSource}. */
export function classifyFrom(from: unknown): FromSource {
  if (typeof from === 'string') {
    return { kind: 'reference', name: from };
  }
  if (isQueryFragmentObject(from)) {
    return { kind: 'query', query: from };
  }
  if (isTaggedQuery(from)) {
    return { kind: 'tagged_query', query: from };
  }
  if (isExpression(from)) {
    // `isExpression` proves the structural shape; the value is one of the
    // `Expression` variants the union can't be narrowed to structurally.
    return { kind: 'expression', expression: from as Expression };
  }
  return { kind: 'data', value: from };
}

/** A block source accepted by a query `from` slot. */
export type QuerySlotFrom = QueryTableExpressionText | Expression | TaggedQuery;

/**
 * Converts a block source for use in a query `from` slot. View-table references
 * become `query` levels, and `{ sql }` queries become `unbound_query` levels.
 */
export function fromForQuerySlot(
  from: unknown,
  options?: { isViewTable?: (name: string) => boolean },
): QuerySlotFrom {
  const source = classifyFrom(from);
  switch (source.kind) {
    case 'reference':
      return options?.isViewTable?.(source.name) ? { query: { from: source.name } } : source.name;
    case 'query':
      return { unbound_query: source.query };
    case 'tagged_query':
      return source.query;
    case 'expression':
      return source.expression;
    case 'data':
      return { '@expr/literal': source.value };
  }
}
