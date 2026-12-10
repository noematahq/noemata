import { NodeRead } from '../node_read.ts';
import type {
  QueryExpressionNode,
  QueryNode,
  QueryRelationNode,
  QuerySelectItemNode,
  QuerySelectListItemNode,
  QueryQueryExpressionNode,
  QuerySelectNode,
  QuerySetOperationNode,
} from '../query_node.ts';
import { q } from '../query_node.ts';
import type { QueryParser } from '../query_parser.ts';
import type { QueryCatalogs } from '../query_catalogs.ts';
import { withEntryNamesIn } from './levels.ts';

/**
 * Narrows a projection over a table or table function when each required name
 * has one source item and no excluded name is selected.
 */
export function narrowSourceProjection(
  input: QueryRelationNode | NodeRead<QueryRelationNode>,
  required: readonly string[],
  dialect: QueryParser & QueryCatalogs,
  excluded: readonly string[] = [],
): QueryRelationNode | undefined {
  const relation = NodeRead.from(input);
  if (required.length === 0) {
    return undefined;
  }
  if (relation.is('set_operation')) {
    return narrowUnionAll(relation, required, dialect, excluded);
  }
  if (!relation.is('select')) {
    return undefined;
  }
  if (relation.has('with')) {
    return narrowScalarWrap(relation, required, dialect, excluded);
  }
  const from = relation.optional('from');
  if (from === undefined || !readsOneTable(from.node, dialect) || hasOtherClauses(relation)) {
    return undefined;
  }
  const excludedOrigins = new Set<string>();
  for (const name of excluded) {
    const origins = dialect.columnReferenceOrigins(name);
    if (origins === undefined) {
      return undefined;
    }
    for (const origin of origins) {
      excludedOrigins.add(origin);
    }
  }
  const occurrences = new Map(required.map((name) => [name, 0]));
  const candidates = [...new Set([...required, ...excludedOrigins])];
  const narrowed: QuerySelectItemNode[] = [];
  for (const item of relation.list('items')) {
    const parts = selectItemParts(item, dialect);
    if (parts === undefined) {
      return undefined;
    }
    const { expression, alias, name } = parts;
    let selected: readonly string[] | undefined;
    if (name !== undefined && (alias === undefined || alias === name)) {
      // Preserve explicit items, including their missing-column errors.
      narrowed.push(q.uncached.selectItem(q.uncached.ident(name)));
      selected = [name];
    } else if (alias === undefined) {
      const selection = dialect.columnSelection(expression.wrapped(), candidates);
      selected = selection?.matches;
      if (selection?.expression !== undefined) {
        narrowed.push(q.uncached.selectItem(selection.expression));
      }
    }
    if (selected === undefined || selected.some((name) => excludedOrigins.has(name))) {
      return undefined;
    }
    for (const selectedName of selected) {
      if (occurrences.has(selectedName)) {
        occurrences.set(selectedName, occurrences.get(selectedName)! + 1);
      }
    }
  }
  if ([...occurrences.values()].some((count) => count !== 1)) {
    return undefined;
  }
  // The other fields hold the prepared body's nodes, which read their slots in this environment.
  return relation.environment.wrap(
    q.uncached.select({ ...relation.node.body, items: narrowed }),
  ) as QueryRelationNode;
}

/**
 * Narrows a projection under a non-recursive scalar `WITH` wrap that selects
 * `*` from a subquery. Declines when a binding could shadow a required name.
 */
function narrowScalarWrap(
  relation: NodeRead<QuerySelectNode>,
  required: readonly string[],
  dialect: QueryParser & QueryCatalogs,
  excluded: readonly string[],
): QueryRelationNode | undefined {
  const own = relation.node.body.with;
  const from = relation.optional('from');
  const items = relation.list('items');
  const star = items.length === 1 ? items[0]! : undefined;
  if (
    own === undefined ||
    own.recursive ||
    from === undefined ||
    !(from.is('select') || from.is('set_operation')) ||
    star === undefined ||
    !star.is('select_star') ||
    star.has('qualifier') ||
    relation.readList(own.entries).some((entry) => !entry.is('cse')) ||
    hasOtherClauses(relation, 'with')
  ) {
    return undefined;
  }
  const names = withEntryNamesIn(own, relation.environment);
  const shadowed = required.some((name) => {
    const origins = dialect.columnReferenceOrigins(name);
    return origins === undefined || origins.some((origin) => names.includes(origin));
  });
  if (shadowed) {
    return undefined;
  }
  const narrowed = narrowSourceProjection(from, required, dialect, [...excluded, ...names]);
  // Keep the narrowed projection's references in the original environment.
  return narrowed === undefined
    ? undefined
    : (relation.environment.wrap(
        q.uncached.select({ ...relation.node.body, from: narrowed }),
      ) as QueryRelationNode);
}

/** Whether `relation` has a clause other than its items, `FROM`, context, and `allowed`. */
function hasOtherClauses(
  relation: NodeRead<QuerySelectNode>,
  allowed?: keyof QuerySelectNode['body'],
): boolean {
  return Object.keys(relation.node.body).some(
    (key) =>
      key !== 'items' &&
      key !== 'from' &&
      key !== 'context' &&
      key !== allowed &&
      relation.has(key as keyof QuerySelectNode['body']),
  );
}

/**
 * Whether a `FROM` reads one table: a table name or a table function call.
 * An inline view's `from` text, such as `merge('system', '^metric_log')`, is
 * a text leaf until the dialect parses it.
 */
function readsOneTable(from: QueryNode, dialect: QueryParser): boolean {
  const { kind } = from.parse(dialect.context);
  return kind === 'identifier' || kind === 'table_function';
}

/**
 * Narrows each arm of a `UNION ALL` without other clauses as
 * {@link narrowSourceProjection} narrows a projection. The arms select by
 * position, so every arm must select each column by name, and every narrowed
 * arm must select the same items in the same order.
 */
function narrowUnionAll(
  relation: NodeRead<QuerySetOperationNode>,
  required: readonly string[],
  dialect: QueryParser & QueryCatalogs,
  excluded: readonly string[],
): QueryRelationNode | undefined {
  const { operator, quantifier } = relation.node.body;
  if (
    !('union' in operator) ||
    quantifier === undefined ||
    !('all' in quantifier) ||
    relation.has('with') ||
    relation.has('order_by') ||
    relation.has('offset') ||
    relation.has('fetch')
  ) {
    return undefined;
  }
  // UNION ALL matches columns by position, and the columns a pattern selects
  // depend on each arm's table. Arms that select every column by name keep
  // every item when narrowed, so equal items keep the arms aligned.
  if (
    !selectsByName(relation.field('left'), dialect) ||
    !selectsByName(relation.field('right'), dialect)
  ) {
    return undefined;
  }
  const left = narrowArm(relation.field('left'), required, dialect, excluded);
  const right = narrowArm(relation.field('right'), required, dialect, excluded);
  if (left === undefined || right === undefined || itemsKey(left) !== itemsKey(right)) {
    return undefined;
  }
  // Each narrowed arm reads the same outside the set operation's environment, and the operator
  // and quantifier hold no node, so the set operation needs no invocation around it.
  return q.uncached.setOperation({ operator, quantifier, left, right });
}

/** {@link narrowSourceProjection} of a set-operation arm. */
function narrowArm(
  arm: NodeRead<QueryQueryExpressionNode>,
  required: readonly string[],
  dialect: QueryParser & QueryCatalogs,
  excluded: readonly string[],
): QueryQueryExpressionNode | undefined {
  if (!arm.is('select') && !arm.is('set_operation')) {
    return undefined;
  }
  // A narrowed select or set operation is an arm again.
  return narrowSourceProjection(arm, required, dialect, excluded) as
    QueryQueryExpressionNode | undefined;
}

/**
 * Returns the structural keys of the selected items in order. Set operations
 * use their left arm's items, and an unqualified `SELECT *` over a subquery
 * uses the subquery's items.
 */
function itemsKey(arm: QueryQueryExpressionNode): string {
  const read = NodeRead.of(arm);
  if (read.is('select')) {
    const subquery = starSubquery(read);
    if (subquery !== undefined) {
      return itemsKey(subquery.wrapped());
    }
    return read
      .list('items')
      .map((item) => item.structuralKey)
      .join(',');
  }
  return read.is('set_operation') ? itemsKey(read.field('left').wrapped()) : read.structuralKey;
}

/**
 * Whether every item selects a column by its name. Checks both set-operation
 * arms and follows an unqualified `SELECT *` into its subquery.
 */
function selectsByName(arm: NodeRead<QueryQueryExpressionNode>, dialect: QueryParser): boolean {
  if (arm.is('set_operation')) {
    return selectsByName(arm.field('left'), dialect) && selectsByName(arm.field('right'), dialect);
  }
  if (!arm.is('select')) {
    return false;
  }
  const subquery = starSubquery(arm);
  if (subquery !== undefined) {
    return selectsByName(subquery, dialect);
  }
  return arm.list('items').every((item) => {
    const parts = selectItemParts(item, dialect);
    return parts?.name !== undefined && (parts.alias === undefined || parts.alias === parts.name);
  });
}

/** Returns the subquery under an unqualified `SELECT *`, when it is a select or set operation. */
function starSubquery(
  select: NodeRead<QuerySelectNode>,
): NodeRead<QuerySelectNode | QuerySetOperationNode> | undefined {
  const items = select.list('items');
  const star = items.length === 1 ? items[0]! : undefined;
  const from = select.optional('from');
  return star !== undefined &&
    star.is('select_star') &&
    !star.has('qualifier') &&
    from !== undefined &&
    (from.is('select') || from.is('set_operation'))
    ? from
    : undefined;
}

/**
 * Returns a select item's expression, alias, and name when the expression is
 * a one-part identifier. Returns `undefined` for `*` and nested aliases.
 */
function selectItemParts(
  item: NodeRead<QuerySelectListItemNode>,
  dialect: QueryParser,
):
  | {
      expression: NodeRead<QueryExpressionNode>;
      alias: string | undefined;
      name: string | undefined;
    }
  | undefined {
  let expression: NodeRead<QueryExpressionNode>;
  let alias: string | undefined;
  if (item.is('select_item')) {
    expression = item.field('expression');
  } else if (item.is('aliased_select_item')) {
    const selected = item.field('item');
    if (!selected.is('select_item')) {
      return undefined;
    }
    expression = selected.field('expression');
    alias = item.field('alias').node.body;
  } else {
    return undefined;
  }
  const node = NodeRead.of(expression.node.parse(dialect.context), expression.environment).view()
    .node;
  const name =
    node.kind === 'identifier'
      ? typeof node.body === 'string'
        ? node.body
        : node.body.length === 1
          ? node.body[0]
          : undefined
      : undefined;
  return { expression, alias, name };
}
