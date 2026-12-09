import { NodeRead } from '../node_read.ts';
import type { QueryExpressionNode, QueryNode, QueryBuilder } from '../query_node.ts';
import type { QueryNodeVisitor } from '../query_node_visitor.ts';
import type { QueryParser } from '../query_parser.ts';
import type { QueryCatalogs } from '../query_catalogs.ts';
import { structuralKeyIn } from '../structural_key_in.ts';
import { NodeContext } from '../node_context.ts';
import type { DefinitionName, DefinitionPosition, DefinitionScope } from './expand_definitions.ts';
import { DefinitionExpander } from './expand_definitions.ts';
import type { ViewTableSpec } from './view_spec.ts';

/**
 * The expressions a window partition keeps equal across its rows, expanded
 * over the table's scalars to physical columns and compared in the dialect's
 * canonical form.
 */
export interface PartitionMembers {
  /** The structural keys of the canonical, expanded member expressions. */
  keys: ReadonlySet<string>;
  /** The members that are a whole physical column, by name. */
  columns: ReadonlySet<string>;
}

/** The members of a partition that cannot be read: only literals and parameters are constant over it. */
export const NO_MEMBERS: PartitionMembers = { keys: new Set(), columns: new Set() };

/** A table scalar as partition members read it. */
interface MemberScalar {
  body: QueryExpressionNode;
  /** See `ViewScalarSpec.determines`. */
  determines?: readonly QueryExpressionNode[];
}

/**
 * The scope that expands a table's names: each row scalar to its body, and
 * each of `kept` (the table's aggregates) left as a name.
 */
export function tableScope(
  scalars: ReadonlyMap<string, { body: QueryExpressionNode }>,
  kept: Iterable<string>,
): DefinitionScope {
  const scope = new Map<string, DefinitionName>();
  for (const [name, scalar] of scalars) {
    scope.set(name, { body: scalar.body });
  }
  for (const name of kept) {
    scope.set(name, { kept: {} });
  }
  return scope;
}

/**
 * Returns the members shared by the partitions of every window in `windows`,
 * one list of `PARTITION BY` expressions per window. A name of a scalar that
 * declares `determines` stands for the expressions it determines, so a
 * partition over a series hash has the series' identity and descriptive
 * expressions as members. An expression that calls an impure function is no
 * member. Returns {@link NO_MEMBERS} when an expression cannot be expanded.
 */
export function partitionMembers(
  windows: ReadonlyArray<readonly QueryExpressionNode[]>,
  scope: DefinitionScope,
  scalars: ReadonlyMap<string, MemberScalar>,
  dialect: QueryParser & QueryCatalogs,
  build: QueryBuilder,
): PartitionMembers {
  const expander = new DefinitionExpander(scope, dialect, { parameters: 'keep', build });
  let shared: PartitionMembers | undefined;
  for (const expressions of windows) {
    const keys = new Set<string>();
    const columns = new Set<string>();
    for (const expression of expressions.flatMap((node) => determined(node, scalars))) {
      const expanded = expander.expand(expression);
      if ('refused' in expanded) {
        return NO_MEMBERS;
      }
      const canonical = NodeRead.of(dialect.canonicalExpression(expanded.expression)).view();
      if (!pure(canonical, dialect)) {
        continue;
      }
      keys.add(canonical.structuralKey);
      if (canonical.is('identifier')) {
        columns.add(pathName(canonical.node.body));
      }
    }
    shared =
      shared === undefined
        ? { keys, columns }
        : {
            keys: new Set([...shared.keys].filter((key) => keys.has(key))),
            columns: new Set([...shared.columns].filter((column) => columns.has(column))),
          };
  }
  return shared ?? NO_MEMBERS;
}

function determined(
  node: QueryExpressionNode,
  scalars: ReadonlyMap<string, MemberScalar>,
): readonly QueryExpressionNode[] {
  const seen = NodeRead.of(node).view();
  const determines = seen.is('identifier')
    ? scalars.get(pathName(seen.node.body))?.determines
    : undefined;
  return determines ?? [node];
}

/**
 * Replaces select aliases in `expression` with the expressions they name,
 * following ClickHouse resolution in `WHERE`, `GROUP BY`, and aggregate
 * arguments. An alias takes precedence over a column. Inside an alias's own
 * expression, its name refers to the column it shadows. Table scalars remain
 * names. Returns `undefined` when an alias cannot be replaced because of a
 * cycle, subquery, or opaque text that reads one.
 */
export function withSelectAliases(
  expression: QueryExpressionNode | NodeRead<QueryExpressionNode>,
  aliases: NonNullable<DefinitionPosition['aliases']>,
  dialect: QueryParser & QueryCatalogs,
  build: QueryBuilder,
): QueryExpressionNode | undefined {
  const written = expression instanceof NodeRead ? expression.wrapped() : expression;
  if (aliases.size === 0) {
    return written;
  }
  const expanded = new DefinitionExpander(NO_SCOPE, dialect, { parameters: 'keep', build }).expand(
    written,
    { aliases },
  );
  return 'refused' in expanded ? undefined : expanded.expression;
}

const NO_SCOPE: DefinitionScope = new Map();

/**
 * Whether `expression`, read on the rows of a table, has one value on all rows of
 * each partition over every member set in `partitions`. It does when,
 * expanded over the table's scalars, every part of it is a literal or
 * parameter, a member, a whole member column (or a key of one), or a pure
 * function of such parts. An aggregate, a window, a subquery, opaque text, or
 * an expression that cannot be expanded is not constant. `expander` expands
 * over the table's scalars ({@link tableExpander}); a caller that checks
 * several expressions of one table passes one expander, which expands each
 * scalar once.
 */
export function constantOverPartitions(
  expression: QueryExpressionNode | NodeRead<QueryExpressionNode>,
  partitions: readonly PartitionMembers[],
  dialect: QueryParser & QueryCatalogs,
  expander: DefinitionExpander,
): boolean {
  const written = expression instanceof NodeRead ? expression.wrapped() : expression;
  const expanded = expander.expand(written);
  if ('refused' in expanded) {
    return false;
  }
  if (partitions.length === 0) {
    return true;
  }
  const canonical = dialect.canonicalExpression(expanded.expression);
  const context = NodeContext.parsing(dialect);
  return partitions.every((members) =>
    canonical.visit(CONSTANT, { members, catalogs: dialect }, context),
  );
}

/**
 * An expander over `table`'s scalars, with its aggregates kept as names.
 * `build` builds the expansion of a macro; see `ViewSpec.build`.
 */
export function tableExpander(
  table: Pick<ViewTableSpec, 'scalars' | 'aggregates'>,
  dialect: QueryParser & QueryCatalogs,
  build: QueryBuilder,
): DefinitionExpander {
  return new DefinitionExpander(tableScope(table.scalars, table.aggregates.keys()), dialect, {
    parameters: 'keep',
    build,
  });
}

/** The members of one partition and the dialect that tells pure functions apart. */
interface ConstantScope {
  members: PartitionMembers;
  catalogs: QueryCatalogs;
}

/**
 * Whether the visited node, read in `context`, is a member; an aggregate, a
 * window, a subquery, or text is constant only as one.
 */
function isMember(node: QueryNode, { members }: ConstantScope, context: NodeContext): boolean {
  return members.keys.has(structuralKeyIn(node, context));
}

/** Whether a child has more than one value on the rows of a partition. */
function varies(child: QueryNode, context: NodeContext, scope: ConstantScope): boolean {
  return !child.visit(CONSTANT, scope, context);
}

const constantChildren = (node: QueryNode, scope: ConstantScope, context: NodeContext): boolean =>
  !context.someChild(node, varies, scope);

/** A member, or a pure combination of constant children. */
const memberOrConstantChildren = (
  node: QueryExpressionNode,
  scope: ConstantScope,
  context: NodeContext,
): boolean => isMember(node, scope, context) || constantChildren(node, scope, context);

const alwaysConstant = (): boolean => true;

/** Whether a node has one value on all rows of a partition over the scope's members. */
const CONSTANT: QueryNodeVisitor<boolean, ConstantScope> = {
  native: (node, scope, context) => node.body.node.visit(CONSTANT, scope, context),
  literal: alwaysConstant,
  param: alwaysConstant,
  placeholder: alwaysConstant,
  interval_literal: alwaysConstant,
  function_call: (node, scope, context) =>
    scope.catalogs.isPureFunction(pathName(node.body.name)) &&
    memberOrConstantChildren(node, scope, context),
  identifier: (node, scope, context) =>
    isMember(node, scope, context) || scope.members.columns.has(pathName(node.body)),
  syntax: isMember,
  macro: isMember,
  window: isMember,
  over: isMember,
  aggregate_call: isMember,
  scalar_subquery: isMember,
  in: (node, scope, context) =>
    isMember(node, scope, context) ||
    (!('subquery' in node.body.source) && constantChildren(node, scope, context)),
  binary: memberOrConstantChildren,
  unary: memberOrConstantChildren,
  coalesce: memberOrConstantChildren,
  case: memberOrConstantChildren,
  cast: memberOrConstantChildren,
  subscript: memberOrConstantChildren,
  row: memberOrConstantChildren,
  like: memberOrConstantChildren,
  between: memberOrConstantChildren,
  is_null: memberOrConstantChildren,
  cte: constantChildren,
  cse: constantChildren,
  window_specification: constantChildren,
  window_reference: constantChildren,
  named_window: constantChildren,
  select_item: constantChildren,
  aliased_select_item: constantChildren,
  select_star: constantChildren,
  sort: constantChildren,
  expressions: constantChildren,
  grouping_sets: constantChildren,
  group_by_clause: constantChildren,
  node_list: constantChildren,
  rollup: constantChildren,
  cube: constantChildren,
  aliased_relation: constantChildren,
  table_function: constantChildren,
  join: constantChildren,
  select: constantChildren,
  values: constantChildren,
  set_operation: constantChildren,
  // A slot that no entered invocation declares holds no value.
  unbound: alwaysConstant,
};

/** Whether `read` calls no function the dialect calls impure. */
function pure(read: NodeRead, catalogs: QueryCatalogs): boolean {
  const seen = read.view();
  if (seen.is('function_call') && !catalogs.isPureFunction(pathName(seen.node.body.name))) {
    return false;
  }
  return seen.everyChild((child) => pure(child, catalogs));
}

function pathName(path: string | readonly string[]): string {
  return typeof path === 'string' ? path : path.join('.');
}
