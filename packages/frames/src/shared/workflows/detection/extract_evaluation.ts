import type { QueryBuilder, QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { isQueryIdentifierObject } from '@noemata/sql/query_fragment.ts';
import type { DynamicQuerySelectItem } from '@noemata/sql/structured_query.ts';
import {
  aliasedSelectItem,
  isQueryAliasMap,
  isQueryGroupingLabel,
} from '@noemata/sql/structured_query.ts';
import type {
  DetectionExtract,
  ResolvedDetectionExtract,
} from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { StructuredRangeQueryNode } from '../../blocks/nodes/expressions/query/authored_structured_query_node.ts';
import { lowerSelectClauses } from '../../blocks/nodes/expressions/query/lower_query_expression.ts';
import { DETECTION_LEVEL_COLUMN } from './detection_columns.ts';
import type { ExtractDetectionNode } from './detection_node.ts';
import type { QueryNumberLiteralNode } from './detection_query.ts';

import {
  detectionSourceStatementRun,
  type DetectionSourceClauses,
  type DetectionSourceStatementRun,
} from './detection_source_query.ts';

/**
 * The widened select-item shape the compose function produces: an authored
 * item, or one carrying a pre-built query-expression node (the CASE the
 * classification lowers to). The compiler reads the widened shape through
 * `@expr/query`'s structured schema (`TaggedQuery | Expression` in the
 * nested slot, `Expression` in the value positions).
 */
type ExtractSelectItem = DynamicQuerySelectItem<never, QueryExpressionNode>;

/** Source time columns an extract reads the record time from, in order. */
export const EXTRACT_TIME_COLUMNS = ['_ts', 'Timestamp', 'TimeUnix'] as const;

/** The output names an authored select clause determines statically. */
function selectOutputNames(select: NonNullable<DetectionExtract['select']>): string[] {
  const items = Array.isArray(select) ? select : [select];
  return items.flatMap((item) => {
    if (typeof item === 'string') {
      return [item];
    }
    // An `as` map names its outputs by its keys; an unaliased expression is
    // named by its own text, which is how the database names it.
    if (isQueryAliasMap(item)) {
      return Object.keys(item.as);
    }
    if (isQueryGroupingLabel(item)) {
      // Reachable only through the widened `DynamicQuerySelectItem` type; a
      // detection extract's authoring surface uses text-only value expressions,
      // so the placeholder cannot appear as a bare item in practice. Guard for
      // completeness of the type-narrow and surface the misuse.
      throw new Error(
        'A detection extract cannot project a `{ grouping: {} }` placeholder as an unaliased item.',
      );
    }
    return [isQueryIdentifierObject(item) ? item.identifier : item.sql];
  });
}

/**
 * The extract evaluation as one query over the authored source, built when
 * the instance node is constructed. Every piece of SQL is authored, so the
 * dialect belongs to the author and nothing here adds a database round trip:
 *
 * - `from`/`where`/`select`/`group_by` shape the copied rows; `order_by`
 *   (default `_ts` descending under a `limit`) and `limit` cap them. A
 *   view-table source names its time column, so an authored `select` that
 *   leaves it out gets `_ts` appended — the record time should not require
 *   restating the timestamp the view already declares. A summarizing select
 *   (`group_by`) has no per-row source time and is left alone.
 * - Classification lowers into the same select as one `CASE` item: the
 *   highest-severity predicate that matches wins, `NULL` otherwise, aliased
 *   as the `level` column. Predicates run at the source-column scope, so
 *   they may still reference columns the authored `select` drops.
 *
 * For a kept instance node, the returned statement is an `InstanceStatement`.
 */
export function extractEvaluation(
  build: QueryBuilder,
  node: ExtractDetectionNode,
  limit: QueryNumberLiteralNode | null,
  dialect: QueryDialect,
  kept: boolean,
): DetectionSourceStatementRun {
  const { items, where, group_by, order_by } = node.clauses;
  return detectionSourceStatementRun(
    build,
    {
      relation: node.source.relation(dialect, build),
      items,
      ...(where !== undefined && { where }),
      ...(group_by !== undefined && { group_by }),
      ...(order_by !== undefined && { order_by }),
      ...(limit !== null && { limit }),
    },
    'query',
    kept,
  );
}

/** The resolved `limit` of `input` as a literal, or `null` without one, built with the definition node. */
export function extractLimit(
  build: QueryBuilder,
  input: ResolvedDetectionExtract,
): QueryNumberLiteralNode | null {
  return input.limit === undefined ? null : build.number(input.limit);
}

/** The clauses of an extract query besides its `limit`, which the settings resolve. */
export type ExtractClauses = Omit<DetectionSourceClauses, 'limit'>;

/**
 * The clauses of the authored extract `extract` besides its `limit`, lowered
 * as document syntax: the copied columns, the classification `classify`
 * (`null` without one), and the order. `where` is the node of the authored
 * `where`.
 */
export function extractClauses(
  build: QueryBuilder,
  extract: Pick<DetectionExtract, 'from' | 'select' | 'group_by' | 'order_by' | 'limit'>,
  where: QueryExpressionNode | null,
  classify: QueryExpressionNode | null,
): ExtractClauses {
  let select: ExtractSelectItem[] | undefined =
    extract.select === undefined
      ? undefined
      : Array.isArray(extract.select)
        ? [...extract.select]
        : [extract.select];
  if (
    select !== undefined &&
    typeof extract.from === 'string' &&
    extract.group_by === undefined &&
    !selectOutputNames(extract.select!).some(
      (name) => name === '*' || (EXTRACT_TIME_COLUMNS as readonly string[]).includes(name),
    )
  ) {
    select = [...select, '_ts'];
  }
  if (classify !== null) {
    select = [
      ...(select ?? ['*']),
      aliasedSelectItem<never, QueryExpressionNode>(DETECTION_LEVEL_COLUMN, classify),
    ];
  }
  // The source-time default only applies to per-row copies: a summarizing
  // `group_by` select has no `_ts` to order by after aggregation.
  const orderBy =
    extract.order_by ??
    (extract.limit !== undefined && extract.group_by === undefined
      ? { by: { _ts: 'DESC' as const } }
      : undefined);
  const body = lowerSelectClauses(
    StructuredRangeQueryNode,
    {
      ...(where !== null && { where }),
      ...(select !== undefined && { select }),
      // The lowering projects a missing dimension only when it is a column name
      // (text or `{ identifier }`), which a dimension node is not before the
      // dialect parses it.
      ...(extract.group_by !== undefined && { group_by: extract.group_by }),
      ...(orderBy !== undefined && { order_by: orderBy }),
    },
    build,
  );
  return {
    items: build.nodeList(body.items),
    ...(body.where !== undefined && { where: body.where }),
    ...(body.group_by !== undefined && { group_by: body.group_by }),
    ...(body.order_by !== undefined && { order_by: body.order_by }),
  };
}
