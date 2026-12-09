import isPlainObject from 'lodash-es/isPlainObject.js';
import { isQueryFragment } from '@noemata/sql/query_fragment.ts';
import { QUERY_JOIN_TAGS } from '@noemata/sql/structured_query.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { AnyQueryExpression } from '@noemata/frames-schema/blocks/nodes/expressions/query/any_query_expression.ts';
import {
  isTaggedQuery,
  type TaggedQuery,
} from '@noemata/frames-schema/blocks/nodes/expressions/query/tagged_query.ts';

/** Callbacks for query relation positions and non-query CTE bodies. */
interface RelationPositionMap {
  /** The value of a `from`, `union_all` arm, or join `from` that is not a tagged query. */
  position: (value: unknown) => unknown;
  /** The `cte` of a `with` entry that is not a tagged query. */
  cte: (value: unknown) => unknown;
}

/**
 * Applies `map.position` to each `from`, `union_all` arm, and join target's
 * `from`. Recurses into tagged queries in those positions and in
 * `with.<name>.cte`; applies `map.cte` to other CTE values. Leaves SQL text
 * levels and clauses with the wrong value type unchanged.
 */
export function mapRelationPositions<Q extends AnyQueryExpression | TaggedQuery>(
  query: Q,
  map: RelationPositionMap,
): Q {
  const { type, value } = fromExternalVariant(query);
  if (isQueryFragment(value) || !isPlainObject(value)) {
    return query;
  }
  const level = value as Record<string, unknown>;
  const body: Record<string, unknown> = { ...level };
  const position = (from: unknown) =>
    isTaggedQuery(from) ? mapRelationPositions(from, map) : map.position(from);
  const target = (fields: unknown) =>
    isPlainObject(fields) && 'from' in (fields as object)
      ? { ...(fields as object), from: position((fields as { from: unknown }).from) }
      : fields;
  if ('from' in level) {
    body.from = position(level.from);
  }
  if (Array.isArray(level.union_all)) {
    body.union_all = level.union_all.map(position);
  }
  for (const tag of QUERY_JOIN_TAGS) {
    const targets = level[tag];
    if (targets !== undefined) {
      body[tag] = Array.isArray(targets) ? targets.map(target) : target(targets);
    }
  }
  if (isPlainObject(level.with)) {
    body.with = Object.fromEntries(
      Object.entries(level.with as Record<string, unknown>).map(([name, entry]) => {
        if (!isPlainObject(entry) || !('cte' in (entry as object))) {
          return [name, entry];
        }
        const { cte } = entry as { cte: unknown };
        return [
          name,
          {
            ...(entry as object),
            cte: isTaggedQuery(cte) ? mapRelationPositions(cte, map) : map.cte(cte),
          },
        ];
      }),
    );
  }
  return { [type]: body } as Q;
}

/**
 * Returns strings in `value` and keys from its plain objects, including SQL
 * text, table names, and `with` entry names. Other value types contribute
 * nothing.
 */
export function textsOf(value: unknown, texts: string[] = []): string[] {
  if (typeof value === 'string') {
    texts.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) {
      textsOf(item, texts);
    }
  } else if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      texts.push(key);
      textsOf(item, texts);
    }
  }
  return texts;
}
