import { NodeRead } from '@noemata/sql/node_read.ts';
import type { QueryNode, QuerySelectNode, QuerySortNode } from '@noemata/sql/query_node.ts';
import { NO_ORDERING, type TableOrderKey } from '@noemata/table/table_ordering.ts';
import { bareColumnName } from './bare_column_name.ts';

/**
 * The row order of the result of the compiled statement `node`: the keys of
 * the root level's `ORDER BY`, up to the first key that is not a bare column
 * name. A root that is a `SELECT * FROM (<level>)`, as the assembly wraps a
 * level under the view's `WITH` entries, has the order of the level. A
 * template invocation is read through its prepared body and its slot values.
 */
export function resultOrdering(node: QueryNode): readonly TableOrderKey[] {
  return levelOrdering(NodeRead.of(node)) ?? NO_ORDERING;
}

/**
 * The row order of `level` as a statement root (see {@link resultOrdering}),
 * or `undefined` when the order depends on a slot that no entered invocation
 * declares.
 */
function levelOrdering(level: NodeRead): readonly TableOrderKey[] | undefined {
  if (level.unbound) {
    return undefined;
  }
  if (!level.is('select')) {
    return NO_ORDERING;
  }
  if (!level.has('order_by')) {
    const from = level.optional('from');
    const star = isStarWrap(level);
    if (star === undefined) {
      return undefined;
    }
    return star && from !== undefined ? levelOrdering(from) : NO_ORDERING;
  }
  const ordering: TableOrderKey[] = [];
  for (const sort of level.list('order_by')) {
    if (sort.unbound || sort.is('syntax')) {
      return undefined;
    }
    const key = orderKey(sort as NodeRead<QuerySortNode>);
    if (key === null) {
      return undefined;
    }
    if (key === undefined) {
      break;
    }
    ordering.push(key);
  }
  return ordering.length === 0 ? NO_ORDERING : ordering;
}

/**
 * Whether `level` selects every column of its `FROM` without changing or
 * reordering its rows, or `undefined` when that depends on a slot that no
 * entered invocation declares.
 */
function isStarWrap(level: NodeRead<QuerySelectNode>): boolean | undefined {
  const items = level.list('items');
  const [item] = items;
  if (item?.unbound === true) {
    return undefined;
  }
  const { body } = level.node;
  const absent = (value: QueryNode | undefined): boolean | undefined => {
    const read = level.read(value);
    return read === undefined ? true : read.unbound ? undefined : false;
  };
  const clauses = [absent(body.where), absent(body.having)];
  if (clauses.includes(undefined)) {
    return undefined;
  }
  return (
    items.length === 1 &&
    item!.is('select_star') &&
    item!.node.body.qualifier === undefined &&
    body.quantifier === undefined &&
    clauses.every(Boolean) &&
    !level.has('group_by') &&
    body.named_windows === undefined &&
    !level.has('offset') &&
    !level.has('fetch')
  );
}

/**
 * The order key of `sort`, `undefined` when it sorts by something other than
 * a column name, or `null` when its expression is a slot that no entered
 * invocation declares.
 */
function orderKey(sort: NodeRead<QuerySortNode>): TableOrderKey | null | undefined {
  const expression = sort.field('expression');
  if (expression.unbound) {
    return null;
  }
  const column = bareColumnName(expression);
  if (column === undefined) {
    return undefined;
  }
  const { direction, nulls } = sort.node.body;
  return {
    column,
    direction: direction !== undefined && 'desc' in direction ? 'desc' : 'asc',
    ...(nulls !== undefined && { nulls: 'first' in nulls ? 'first' : 'last' }),
  };
}
