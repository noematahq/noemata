import type { QueryValueExpression } from '@noemata/sql/query_fragment.ts';
import { isQueryIdentifierObject } from '@noemata/sql/query_fragment.ts';
import { isQueryAliasMap, type QuerySelectClause } from '@noemata/sql/structured_query.ts';
import type {
  TableColumn,
  TableColumnValue,
} from '@noemata/frames-schema/blocks/nodes/blocks/cell_column.ts';
import { TableColumnAliasConflictError } from './table_column_errors.ts';

/** Suffix of the output alias a computed `subtitle` is projected under. */
const SUBTITLE_ALIAS_SUFFIX = '__subtitle';

/** The output aliases a select clause adds through its `as` maps. */
export function projectionAliases(select: QuerySelectClause): string[] {
  const items = Array.isArray(select) ? select : [select];
  return items.flatMap((item) => (isQueryAliasMap(item) ? Object.keys(item.as) : []));
}

/** The text of a value expression: what a column name is matched against, and the default `id`. */
function valueExpressionText(expression: QueryValueExpression): string {
  if (typeof expression === 'string') {
    return expression;
  }
  return isQueryIdentifierObject(expression) ? expression.identifier : expression.sql;
}

/**
 * The output column a value column's cell reads. When the source carries a
 * column named by the `value` text, that column; otherwise the alias the
 * computed value is projected under (`id`, else the text).
 */
export function tableColumnValueName(
  column: TableColumnValue,
  sourceNames: ReadonlySet<string>,
): string {
  const text = valueExpressionText(column.value);
  return sourceNames.has(text) ? text : (column.id ?? text);
}

/**
 * The output column a value column's `subtitle` reads, or `undefined` when it
 * has none: the source column the subtitle text names, or the alias its
 * computed subtitle is projected under.
 */
export function tableColumnSubtitleName(
  column: TableColumnValue,
  sourceNames: ReadonlySet<string>,
): string | undefined {
  if (column.subtitle === undefined) {
    return undefined;
  }
  const text = valueExpressionText(column.subtitle);
  return sourceNames.has(text)
    ? text
    : `${tableColumnValueName(column, sourceNames)}${SUBTITLE_ALIAS_SUFFIX}`;
}

/**
 * The result column a table cell's `title`/`format` defaults are read from:
 * the column the cell displays, else the `column` identity. A template or
 * block cell displays no single column, so `column` is the only name it can
 * take its presentation from; `undefined` when it names none.
 */
export function tableColumnPresentationKey(
  column: Exclude<TableColumn, string>,
  sourceNames: ReadonlySet<string>,
): string | undefined {
  if ('value' in column) {
    return tableColumnValueName(column, sourceNames);
  }
  return column.column;
}

/**
 * The `value` and `subtitle` expressions the source does not carry as
 * columns, keyed by the output alias each is projected under. `undefined`
 * when every column names a source column, so the table's query is left as
 * authored. Two columns may share an alias only when they compute the same
 * SQL.
 */
export function tableColumnProjections(
  columns: readonly TableColumn[],
  sourceNames: ReadonlySet<string>,
): Record<string, QueryValueExpression> | undefined {
  const projections: Record<string, QueryValueExpression> = {};
  const add = (alias: string, expression: QueryValueExpression) => {
    const existing = projections[alias];
    if (existing !== undefined && JSON.stringify(existing) !== JSON.stringify(expression)) {
      throw new TableColumnAliasConflictError(
        alias,
        valueExpressionText(existing),
        valueExpressionText(expression),
      );
    }
    projections[alias] = expression;
  };
  for (const column of columns) {
    if (typeof column === 'string' || !('value' in column)) {
      continue;
    }
    if (!sourceNames.has(valueExpressionText(column.value))) {
      add(tableColumnValueName(column, sourceNames), column.value);
    }
    if (column.subtitle !== undefined && !sourceNames.has(valueExpressionText(column.subtitle))) {
      add(`${tableColumnValueName(column, sourceNames)}${SUBTITLE_ALIAS_SUFFIX}`, column.subtitle);
    }
  }
  return Object.keys(projections).length > 0 ? projections : undefined;
}

/**
 * The key of every authored column, in authored order: `id`, else the `value`
 * text (the column it names, or the alias it is computed under), else
 * `column`, else a literal `title`, else the position. Only authored fields, so a persisted key does not move when a
 * title expression resolves differently. A key a later column repeats gets a
 * `#n` suffix, so every column stays addressable.
 */
export function tableColumnKeys(columns: readonly Exclude<TableColumn, string>[]): string[] {
  const seen = new Map<string, number>();
  return columns.map((column, index) => {
    const base =
      column.id ??
      ('value' in column ? valueExpressionText(column.value) : column.column) ??
      (typeof column.title === 'string' ? column.title : undefined) ??
      String(index);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}#${count + 1}`;
  });
}

/**
 * The authored positions to display, in display order: `displayed` resolved
 * against `keys`, skipping keys that name no column and repeats. Every
 * position, in authored order, when `displayed` is absent or leaves nothing.
 */
export function displayedColumnPositions(
  keys: readonly string[],
  displayed: readonly string[] | undefined,
): number[] {
  const all = keys.map((_, index) => index);
  if (displayed === undefined) {
    return all;
  }
  const positionByKey = new Map(keys.map((key, index) => [key, index]));
  const positions: number[] = [];
  for (const key of displayed) {
    const position = positionByKey.get(key);
    if (position !== undefined) {
      positions.push(position);
      positionByKey.delete(key);
    }
  }
  return positions.length > 0 ? positions : all;
}
