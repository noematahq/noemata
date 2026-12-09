import { NodeRead } from '@noemata/sql/node_read.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import {
  isQueryNode,
  q,
  type QueryRelationNode,
  type QueryExpressionNode,
} from '@noemata/sql/query_node.ts';
import { tableRelation } from '@noemata/sql/compile/assembly.ts';
import { view } from '@noemata/sql/native_form.ts';

type ColumnProjection = (columns: ReadonlySet<string>) => ReadonlySet<string> | undefined;

/** Derives pure projection names from a physical schema; unsupported SQL requires DESCRIBE. */
export function projectedColumnNames(
  bound: QueryRelationNode | NodeRead<QueryRelationNode>,
  table: string,
  dialect: QueryDialect,
): ColumnProjection | undefined {
  const relation = NodeRead.from(bound);
  if (relation.is('identifier')) {
    return dialect.render(relation.node).sql ===
      dialect.render(tableRelation(q.uncached, table)).sql
      ? (columns) => columns
      : undefined;
  }
  if (relation.is('aliased_relation') && relation.node.body.columns === undefined) {
    return projectedColumnNames(relation.field('relation'), table, dialect);
  }
  if (!relation.is('select')) {
    return undefined;
  }
  const from = relation.optional('from');
  if (
    from === undefined ||
    Object.entries(relation.node.body).some(
      ([key, value]) =>
        key !== 'from' &&
        key !== 'items' &&
        key !== 'context' &&
        // A slot bound to `undefined` leaves its clause out.
        (!isQueryNode(value) || relation.read(value) !== undefined),
    )
  ) {
    return undefined;
  }
  const input = projectedColumnNames(from, table, dialect);
  if (input === undefined) {
    return undefined;
  }
  const selections: ColumnProjection[] = [];
  for (const item of relation.list('items')) {
    if (item.is('select_star')) {
      if (Object.keys(item.node.body).length > 0) {
        return undefined;
      }
      selections.push((columns) => columns);
      continue;
    }
    const alias = item.is('aliased_select_item') ? item.field('alias').node.body : undefined;
    const selected = item.is('aliased_select_item') ? item.field('item') : item;
    if (!selected.is('select_item')) {
      return undefined;
    }
    const read = selected.field('expression').view();
    // Text parses to the expression it spells; a parsed node is read as it is.
    const node = read.is('syntax')
      ? view((read.node as QueryExpressionNode).parse(dialect.context))
      : read.node;
    const expression = selected.field('expression').wrapped();
    const name =
      node.kind === 'identifier'
        ? typeof node.body === 'string'
          ? node.body
          : node.body.length === 1
            ? node.body[0]
            : undefined
        : undefined;
    if (name !== undefined) {
      selections.push((columns) => (columns.has(name) ? new Set([alias ?? name]) : undefined));
    } else if (alias === undefined && dialect.columnSelection(expression, []) !== undefined) {
      selections.push((columns) => {
        const selection = dialect.columnSelection(expression, [...columns]);
        return selection && selection.matches.length > 0 ? new Set(selection.matches) : undefined;
      });
    } else {
      return undefined;
    }
  }
  return (columns) => {
    const available = input(columns);
    if (available === undefined) {
      return undefined;
    }
    const output = new Set<string>();
    for (const select of selections) {
      const names = select(available);
      if (names === undefined || [...names].some((name) => output.has(name))) {
        // Missing columns must fail; duplicate outputs may be renamed by the database.
        return undefined;
      }
      for (const name of names) {
        output.add(name);
      }
    }
    return output.size > 0 ? output : undefined;
  };
}
