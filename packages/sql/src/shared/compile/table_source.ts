import type { AnalysisContext } from '../analysis_context.ts';
import { q, type QueryExpressionNode, type QueryNode } from '../query_node.ts';
import { NodeRead } from '../node_read.ts';
import { QuerySlotNode } from '../query_slot_node.ts';
import { NodeContext } from '../node_context.ts';
import { tableRelation } from './assembly.ts';

/** A physical scan and the columns a chain of projections exposes unchanged. */
export interface TableSource {
  table: string;
  /** Returns why the column cannot be traced to this scan, or undefined when it can. */
  column(name: string): string | undefined;
  /** Whether the source demonstrably omits a name that could otherwise shadow a scalar binding. */
  excludes(name: string): boolean;
}

export type TableSourceAnalysis = TableSource | { refused: string };

/** Whether the body field `value` is present in `environment`: not a slot bound to `undefined`. */
function present(value: unknown, environment: NodeContext): boolean {
  if (value === undefined) {
    return false;
  }
  if (!QuerySlotNode.is(value)) {
    return true;
  }
  const resolved = environment.resolve(value);
  return resolved === undefined || resolved.value !== undefined;
}

/** The name of an unqualified identifier node, or `undefined` for any other node. */
function identifierName(node: QueryNode): string | undefined {
  return node.kind === 'identifier' && typeof node.body === 'string' ? node.body : undefined;
}

/**
 * Analyzes the source operations of `relation` without changing the query
 * emitted when a resource is refused. A node other than a table, an aliased
 * relation, a projection, or an invocation of one is refused.
 */
export function tableSource(relation: QueryNode, context: AnalysisContext): TableSourceAnalysis {
  return tableSourceIn(relation, context, NodeContext.empty);
}

/**
 * {@link tableSource} of `input` read in `environment`: an invocation reads
 * as its prepared body and a slot as its value, so no bound tree is built.
 */
function tableSourceIn(
  node: QueryNode,
  context: AnalysisContext,
  environment: NodeContext,
): TableSourceAnalysis {
  const dialect = context.renderer;
  const { node: relation, environment: read } = environment.read(node);
  const source = (child: QueryNode): TableSourceAnalysis => tableSourceIn(child, context, read);
  if (QuerySlotNode.is(relation)) {
    return { refused: 'the source is a template slot without a value' };
  }
  if (relation.kind === 'identifier') {
    const table = typeof relation.body === 'string' ? relation.body : relation.body.join('.');
    if (dialect.render(tableRelation(q.uncached, table)).sql !== dialect.render(relation).sql) {
      return {
        refused: 'the source table name cannot be represented without changing its qualification',
      };
    }
    return {
      table,
      column: () => undefined,
      excludes: () => false,
    };
  }
  if (relation.kind === 'syntax' && relation.body.context === undefined) {
    // Relation text that names a table or a table function reads as that node.
    const parsed = relation.parse(context);
    if (parsed !== relation) {
      return source(parsed);
    }
  }
  if (relation.kind === 'table_function') {
    return { refused: `the source is a call to the table function ${relation.body.name}` };
  }
  if (relation.kind === 'aliased_relation' && relation.body.columns === undefined) {
    return source(relation.body.relation);
  }
  if (!(relation.kind === 'select')) {
    return { refused: 'the source is not a physical scan or an understood projection' };
  }
  const body = relation.body as Readonly<Record<string, unknown>>;
  const operation = Object.keys(body).find(
    (key) => key !== 'from' && key !== 'items' && key !== 'context' && present(body[key], read),
  );
  const from = read.readOptional(relation.body.from);
  if (operation !== undefined || from === undefined) {
    return {
      refused: `source operation ${operation ?? 'select without from'} is not supported for resources`,
    };
  }
  const input = tableSourceIn(from.node, context, from.environment);
  if ('refused' in input) {
    return input;
  }
  const selections: Array<(name: string) => boolean | undefined> = [];
  for (const { node: item, environment: itemEnvironment } of read.readList(relation.body.items)) {
    if (item.kind === 'select_star') {
      return { refused: 'the source wildcard does not establish which columns it exposes' };
    }
    if (item.kind !== 'aliased_select_item' && item.kind !== 'select_item') {
      return { refused: 'a source projection item is not a select item' };
    }
    const alias =
      item.kind === 'aliased_select_item'
        ? identifierName(itemEnvironment.read(item.body.alias).node)
        : undefined;
    const selected =
      item.kind === 'aliased_select_item'
        ? itemEnvironment.read(item.body.item)
        : { node: item, environment: itemEnvironment };
    if (selected.node.kind !== 'select_item') {
      return { refused: 'a source projection item is not a select item' };
    }
    const value = selected.environment.read(selected.node.body.expression);
    // A value that holds a slot is held inside invocations, so it reads its slot values.
    const expression = value.environment.wrap(value.node) as QueryExpressionNode;
    const node = NodeRead.of(expression.parse(context)).view().node;
    const name =
      node.kind === 'identifier'
        ? typeof node.body === 'string'
          ? node.body
          : node.body.length === 1
            ? node.body[0]
            : undefined
        : undefined;
    if (name !== undefined && (alias === undefined || alias === name)) {
      const refused = input.column(name);
      if (refused !== undefined) {
        return { refused };
      }
      selections.push((candidate) => candidate === name);
    } else if (
      alias === undefined &&
      context.catalogs.columnSelection(expression, ['']) !== undefined
    ) {
      selections.push((candidate) =>
        context.catalogs.columnSelection(expression, [candidate])?.matches.includes(candidate),
      );
    } else {
      return {
        refused:
          'a source projection changes a column name or value, or has an unresolved selector',
      };
    }
  }
  return {
    table: input.table,
    excludes: (name) => selections.every((select) => select(name) === false),
    column(name) {
      const matches = selections.map((select) => select(name));
      const count = matches.filter(Boolean).length;
      return matches.includes(undefined)
        ? `the source selection of ${name} is unresolved`
        : count !== 1
          ? `the source projects ${name} ${count} times; exactly one unchanged column is required`
          : input.column(name);
    },
  };
}
