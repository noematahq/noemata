import type { ExpressionRewriter } from '@noemata/sql/compile/rewrite_expression.ts';
import { rewriteExpression } from '@noemata/sql/compile/rewrite_expression.ts';
import type { TableScalar } from '@noemata/sql/compile/table_scalars.ts';
import type { QueryBuilder, QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { ParameterizedViewRelationNode } from '../../view/model/parameterized_view_node.ts';
import type { ViewExpressionScalarNode } from '../../view/model/view_scalar_node.ts';
import type { JoinedStoredColumn, StoredColumnJoin } from './stored_column_join.ts';

/**
 * A view table's scalars and predicate with each subexpression that a
 * {@link StoredColumnJoin} holds read from its stored column.
 *
 * The substitution rewrites the expressions the view table declares: its
 * scalar bodies, aggregate bodies, whole-partition bodies, determined
 * expressions and its predicate with the route predicates. A level that
 * writes a joined expression itself reads the internal row scalar of its
 * column (`StoredColumnJoin.levelExpressions`), which {@link scalars} holds
 * for every joined column.
 */
export interface StoredColumnSubstitution {
  /** The join the substitution read. */
  readonly join: StoredColumnJoin;
  /**
   * The scalars with an expression that reads a stored column, rewritten, and
   * an internal row scalar for each joined column, by name.
   */
  readonly scalars: ReadonlyMap<string, TableScalar>;
  /** The table's predicate with the route predicates, rewritten. */
  readonly where: QueryExpressionNode | undefined;
  /** The stored columns each scalar of {@link scalars} reads, by scalar name. */
  readonly reads: ReadonlyMap<string, readonly JoinedStoredColumn[]>;
  /** The stored columns {@link where} reads. */
  readonly whereReads: readonly JoinedStoredColumn[];
}

/**
 * The substitution of `join` in the expressions of `table`. Each expression is
 * walked once from its root, and the outermost match replaces its subtree
 * with the identifier of the stored column, built with `build`. A bare name
 * is not replaced. Inside the body of the scalar `S`, an expression that
 * references `S` is not replaced, because `S` there reads the physical
 * column it shadows. A subquery reads the names of its own `FROM`, so the
 * walk leaves every subquery whole, and it leaves text that the dialect does
 * not parse whole, which includes every lambda: a lambda parameter can shadow
 * a column or scalar of its name. For each joined column, the scalars hold
 * an internal row scalar of the column's name that reads it: an aggregate
 * reads the table's rows through `SELECT *`, which omits a stored column, and
 * a level reads a joined expression it writes itself by that name.
 */
export function substituteStoredColumns(
  table: ParameterizedViewRelationNode<ViewExpressionScalarNode>,
  join: StoredColumnJoin,
  build: QueryBuilder,
): StoredColumnSubstitution {
  const scalars = new Map<string, TableScalar>();
  const reads = new Map<string, readonly JoinedStoredColumn[]>();
  for (const [name, scalar] of table.scalars) {
    const used = new Set<JoinedStoredColumn>();
    const rewritten = substitutedScalar(scalar.input, name, join, build, used);
    if (rewritten !== scalar.input) {
      scalars.set(name, rewritten);
      reads.set(name, [...used]);
    }
  }
  for (const name of join.columns.keys()) {
    scalars.set(name, {
      body: build.ident(name),
      derived: false,
      internal: true,
    });
  }
  const declared = table.scopedWhere;
  const used = new Set<JoinedStoredColumn>();
  const where =
    declared === undefined ? undefined : substitute(declared, join, build, undefined, used);
  return { join, scalars, where, reads, whereReads: [...used] };
}

/** `scalar`, the input of the scalar `name`, with its expressions substituted; `scalar` itself when none changes. */
function substitutedScalar(
  scalar: TableScalar,
  name: string,
  join: StoredColumnJoin,
  build: QueryBuilder,
  used: Set<JoinedStoredColumn>,
): TableScalar {
  const body = substitute(scalar.body, join, build, name, used);
  const { wholePartitions, determines } = scalar;
  const partitions =
    wholePartitions === undefined
      ? undefined
      : substitute(wholePartitions.body, join, build, name, used);
  const determined = determines?.map((expression) =>
    substitute(expression, join, build, undefined, used),
  );
  const same =
    body === scalar.body &&
    partitions === wholePartitions?.body &&
    (determined === undefined || determined.every((node, index) => node === determines![index]));
  if (same) {
    return scalar;
  }
  return {
    body,
    derived: scalar.derived,
    internal: scalar.internal,
    ...(wholePartitions !== undefined
      ? { wholePartitions: { body: partitions!, partition: wholePartitions.partition } }
      : {}),
    ...(determined !== undefined ? { determines: determined } : {}),
  };
}

/**
 * `expression` with each outermost subexpression whose structural key `join`
 * holds replaced by its stored column, adding the column to `used`. `self`
 * names the scalar whose body `expression` is.
 */
function substitute(
  expression: QueryExpressionNode,
  join: StoredColumnJoin,
  build: QueryBuilder,
  self: string | undefined,
  used: Set<JoinedStoredColumn>,
): QueryExpressionNode {
  const rewriter: ExpressionRewriter = {
    read: (read) => {
      if (read.is('identifier')) {
        return undefined;
      }
      // Text the dialect does not parse, such as a lambda, stays whole: a
      // lambda parameter can shadow a column or scalar of its name.
      if (read.is('syntax')) {
        return read.node;
      }
      const joined = join.expressions.get(read.structuralKey);
      if (joined === undefined || (self !== undefined && joined.names.has(self))) {
        return undefined;
      }
      used.add(joined.stored);
      return build.ident(joined.stored.column.name);
    },
  };
  return rewriteExpression(expression, rewriter);
}
