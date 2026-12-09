import type { QueryCatalogs } from './query_catalogs.ts';
import type { QueryExpressionNode } from './query_node.ts';
import { QueryNodeBase } from './query_node_base.ts';

/** The argument of a table function that names the table the call reads. */
export interface TableFunctionTableArgument {
  /** The position of the argument that holds `db.table`, the database, or a nested call. */
  position: number;
  /** Whether the database may take this argument and the table the next one, as `db, table`. */
  split: boolean;
}

/**
 * A table function call split by the dialect's table argument rule, with
 * nested calls in the table argument followed to the innermost call.
 */
export interface TableFunctionParts {
  /** The path of the table the call reads, or `undefined` when it names none. */
  path: string[] | undefined;
  /** The arguments that name {@link path}. */
  tableArguments: QueryExpressionNode[];
  /** Every other argument, of the call and of each nested call: scalar values. */
  values: QueryExpressionNode[];
}

/**
 * Splits a call to the table function `name` by `catalogs.tableFunctionTable`.
 * A name is an identifier path or a string literal with dot-separated parts.
 * When `split` is set, an unqualified or empty first name and the next name
 * form the database and table. A nested call with a plain name in the table
 * argument, such as `merge(…)` inside `clusterAllReplicas(…)`, is split the
 * same way. An argument the rule does not read as a name is a value.
 */
export function tableFunctionParts(
  name: string,
  args: readonly QueryExpressionNode[],
  catalogs: Pick<QueryCatalogs, 'tableFunctionTable'>,
): TableFunctionParts {
  const argument = catalogs.tableFunctionTable(name);
  const at = argument === undefined ? undefined : args[argument.position];
  // The argument read through an authored node or a parsed text leaf.
  const first = at === undefined ? undefined : QueryNodeBase.readThrough(at);
  if (argument === undefined || first === undefined) {
    return { path: undefined, tableArguments: [], values: [...args] };
  }
  const others = (positions: readonly number[]) =>
    args.filter((_, position) => !positions.includes(position));
  if (first.kind === 'function_call' && typeof first.body.name === 'string') {
    const inner = tableFunctionParts(first.body.name, first.body.arguments, catalogs);
    return { ...inner, values: [...others([argument.position]), ...inner.values] };
  }
  const names = nameParts(first);
  if (names === undefined) {
    return { path: undefined, tableArguments: [], values: [...args] };
  }
  const next = args[argument.position + 1];
  const table =
    argument.split && names.length <= 1 && next !== undefined ? nameParts(next) : undefined;
  if (table !== undefined && table.length > 0) {
    const positions = [argument.position, argument.position + 1];
    return {
      path: [...names, ...table],
      tableArguments: [at!, next!],
      values: others(positions),
    };
  }
  return names.length === 0
    ? { path: undefined, tableArguments: [], values: [...args] }
    : { path: names, tableArguments: [at!], values: others([argument.position]) };
}

/**
 * The parts of an identifier path or of a dotted string literal. An empty
 * string has no parts; as the database argument it names the current database.
 */
function nameParts(node: QueryExpressionNode): string[] | undefined {
  const argument = QueryNodeBase.readThrough(node);
  if (argument.kind === 'identifier') {
    return [argument.body].flat();
  }
  if (argument.kind === 'literal' && 'string' in argument.body) {
    const { value } = argument.body.string;
    return value === '' ? [] : value.split('.');
  }
  return undefined;
}
