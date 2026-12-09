import { NodeRead } from '../node_read.ts';
import type {
  QueryExpressionNode,
  QueryRelationNode,
  QuerySelectItemNode,
  QueryQueryExpressionNode,
  QuerySelectNode,
  QuerySetOperationNode,
} from '../query_node.ts';
import { q } from '../query_node.ts';
import type { QueryParser } from '../query_parser.ts';
import type { QueryCatalogs } from '../query_catalogs.ts';

/**
 * Narrows a pure projection when required names have one possible source and
 * binding names are excluded. A projection read inside an invocation is
 * narrowed inside invocations of the entered templates, so it keeps its slot
 * values (see `NodeRead.wrapped`).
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
  const from = relation.optional('from');
  if (
    from === undefined ||
    !from.is('identifier') ||
    Object.keys(relation.node.body).some(
      (key) =>
        key !== 'items' &&
        key !== 'from' &&
        key !== 'context' &&
        relation.has(key as keyof QuerySelectNode['body']),
    )
  ) {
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
 * Narrows each arm of a `UNION ALL` without other clauses as
 * {@link narrowSourceProjection} narrows a projection. The arms select by
 * position, so every narrowed arm must select the same items in the same order.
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

/** The structural keys of the items an arm selects, in order; a set operation selects its left arm's. */
function itemsKey(arm: QueryQueryExpressionNode): string {
  const read = NodeRead.of(arm);
  if (read.is('select')) {
    return read
      .list('items')
      .map((item) => item.structuralKey)
      .join(',');
  }
  return read.is('set_operation') ? itemsKey(read.field('left').wrapped()) : read.structuralKey;
}
