import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';
import type { Table } from '@noemata/table/table.ts';
import type { CollectedExpression } from '../resolve/walk_embedded_expressions.ts';
import type { LoweredQuery, QueryAmbientContext } from './lower_query_expression.ts';
import type { FromRelation } from './resolve_query_expressions.ts';

/**
 * The embedded sub-expressions of a structured query and the reconstruction
 * that inlines their values.
 */
export interface StructuredQueryWalk<R> {
  /** The expressions bound as external tables, by the identifier the query reads. */
  readonly tableBindings: ReadonlyArray<readonly [string, AbstractExpression]>;
  /** The identifiers in {@link tableBindings} that a `from` slot binds. */
  readonly fromBindingIds: ReadonlySet<string>;
  /** The CTE name of each identifier in {@link tableBindings} that a `with.<name>.cte` expression binds. */
  readonly cteBindings: ReadonlyMap<string, string>;
  /** Table data in relation positions of a returned query, keyed by the identifier the query reads. */
  readonly tableValues: ReadonlyArray<readonly [string, Table]>;
  /** The expressions whose present values the reconstruction inlines, in walk order. */
  readonly valueExpressions: readonly CollectedExpression[];
  /** The query with the values of {@link valueExpressions} inlined, in walk order. */
  reconstruct(resolved: ReadonlyArray<unknown>): R;
}

/**
 * A query that a compiler runs: an authored query expression or a query whose
 * levels are built in code. `R` is the reconstruction that {@link lower}
 * lowers, and `U` the node's body. A node keeps only values that are constant for its lifetime, such
 * as its walk.
 */
export abstract class StructuredQueryNode<
  R = unknown,
  U extends object = object,
> extends QueryObjectNode<'structured_query', U> {
  /** The embedded sub-expressions and the reconstruction of the query. */
  abstract get walk(): StructuredQueryWalk<R>;

  /**
   * This query with the `from` slot of each binding identifier in
   * `relations` replaced by its relation. Only called with identifiers of
   * {@link StructuredQueryWalk.fromBindingIds}.
   */
  abstract withFromRelations(
    relations: ReadonlyMap<string, FromRelation>,
  ): StructuredQueryNode<R, U>;

  /**
   * Lowers `reconstructed`, a reconstruction of this query, to a query node
   * whose levels carry the render contexts resolved against `ambient`.
   */
  abstract lower(
    reconstructed: R,
    ambient: QueryAmbientContext,
    dialect: QueryDialect,
  ): LoweredQuery;

  static override is(value: unknown): value is StructuredQueryNode {
    return value instanceof StructuredQueryNode;
  }
}
