import { q } from '@noemata/sql/query_node.ts';
import type { QueryExpressionNode, QueryParamType } from '@noemata/sql/query_node.ts';

/** A value to inject into a predicate, with the parameter type it binds as. */
interface FilterValue {
  value: unknown;
  type: QueryParamType;
}

/** Display text for a value in a chip label. */
function labelValue(value: unknown): string {
  return value === null || value === undefined ? 'null' : String(value);
}

/**
 * A filter the table applies to its OWN output — a predicate over a column of
 * the table's result set, added from a cell's quick menu. Used for columns that
 * aren't frame-view columns (e.g. a grouped table's aggregate aliases like the
 * Claude Code sessions `Workspace`/`Title`): the aggregate is already
 * materialized in the table's query, so the predicate is valid at the table's
 * own level but can't fold frame-wide. Distinct from the frame-wide
 * {@link import('../../../runtime/filter_context.ts').Filter} pushed into the
 * surrounding FilterContext.
 *
 * The predicate is a portable {@link QueryExpressionNode} (value bound via {@link q.uncached.param}
 * with its logical type), so the engine renders it in the active dialect — the
 * type mapping and collision-free parameter naming live on the engine, not here
 * — and the in-memory planner evaluates it over a client-held source. Every
 * filterable cell of a render carries two filters, and only an applied filter
 * reads its predicate, so the predicate is built on the first read.
 */
export class TableLocalFilter {
  /** Dedup identity — the same predicate is only added once. */
  readonly key: string;
  /** Chip text shown above the table body. */
  readonly label: string;
  readonly #column: string;
  readonly #operator: 'eq' | 'neq';
  readonly #value: FilterValue;
  #predicate: QueryExpressionNode | undefined;

  constructor(column: string, title: string, operator: 'eq' | 'neq', value: FilterValue) {
    this.key = `field:${column}:${operator}:${labelValue(value.value)}`;
    this.label = `${title} ${operator === 'neq' ? '≠' : '='} ${labelValue(value.value)}`;
    this.#column = column;
    this.#operator = operator;
    this.#value = value;
  }

  /** The WHERE conjunct, as a portable node the engine renders. */
  get predicate(): QueryExpressionNode {
    // The filter belongs to a render and the comparison holds the bound value,
    // so no table stores its nodes.
    this.#predicate ??= q.uncached.binary(
      q.uncached.ident(this.#column),
      this.#operator === 'neq' ? { not_equal: {} } : { equal: {} },
      // Named after the column it binds, like every other predicate builder —
      // the renderer makes the name placeholder-safe and renames the second of
      // two predicates on the same column.
      q.uncached.param(this.#column, this.#value.value, this.#value.type),
    );
    return this.#predicate;
  }
}

/**
 * A `<column> = <value>` / `<column> != <value>` predicate on the table's own
 * output column. `title` is the column's display title (the chip reads
 * `Title = value`, matching the header); `column` is the identifier filtered.
 */
export function buildFieldPredicate(
  column: string,
  title: string,
  operator: 'eq' | 'neq',
  value: FilterValue,
): TableLocalFilter {
  return new TableLocalFilter(column, title, operator, value);
}

/**
 * Combine the table-local predicates into one `AND` node (the printer
 * parenthesises as precedence needs), or `undefined` for an empty set. The engine renders the result into a `where`
 * fragment for the table's wrapping query.
 */
export function combineTableLocalPredicates(
  filters: readonly TableLocalFilter[],
): QueryExpressionNode | undefined {
  if (filters.length === 0) {
    return undefined;
  }
  return filters
    .map((filter) => filter.predicate)
    .reduce((left, right) => q.uncached.binary(left, { and: {} }, right));
}
