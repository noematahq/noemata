import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { CachedQuery } from '@noemata/sql/query_node.ts';
import type { AnyQueryExpression } from '@noemata/frames-schema/blocks/nodes/expressions/query/any_query_expression.ts';
import { KeptByOtherDialectError } from '@noemata/sql/kept_by_other_dialect_error.ts';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';
import type { ListedTableExpressionType } from '../catalog/catalog_query.ts';
import type { AuthoredStructuredQueryNode } from './authored_structured_query_node.ts';
import type {
  AuthoredLowerings,
  LoweringForms,
  QueryExpressionType,
} from './lower_query_expression.ts';
import type { WalkQueryExpressionsResult } from './resolve_query_expressions.ts';

/** An expression type whose compiler runs one structured query in a query pipeline. */
export type StructuredQueryDefinitionType =
  QueryExpressionType | '@expr/grouping_set' | ListedTableExpressionType;

/** The fragment `{ [type]: input }` of an expression whose compiler runs a structured query. */
export type QueryDefinitionFragment = Readonly<Record<string, unknown>>;

/**
 * The definition of a structured query: the authored fragment
 * `{ [type]: input }` of a query expression, of `@expr/grouping_set`, or of an
 * expression that lists a table. A document builds one for each such fragment
 * when it parses, over the fragment object it holds. A module builds one as
 * the constant shape of the queries it runs. The constructor only stores the
 * type and the fragment.
 *
 * The node keeps the facts that every run of the definition shares: the query
 * expression it runs, that expression's walk, the lowerings of the walk's
 * skeleton, and the query a pipeline runs. Each fact is computed on the first
 * read by the function the reader passes. This module therefore imports no
 * walking or lowering code, and a document that is only parsed pays for none.
 * `query_definition_lowering.ts` and `authored_structured_query_node.ts` hold
 * the readers.
 */
export class QueryDefinitionNode extends QueryObjectNode<
  'query_definition',
  QueryDefinitionFragment
> {
  /** The expression type of the fragment. */
  readonly type: StructuredQueryDefinitionType;
  #expression: AnyQueryExpression | undefined;
  #walk: WalkQueryExpressionsResult | undefined;
  #lowerings: AuthoredLowerings | undefined;
  #query: AuthoredStructuredQueryNode | undefined;
  /** See {@link cached}. A private field, so that a comparison of two nodes does not compare tables. */
  readonly #cached: CachedQuery;

  /**
   * `cached` are the builders of the document that authors the fragment
   * (`DocumentDefinitionNode.cached`), and `q.cached` for a definition that a
   * module holds as a constant.
   */
  constructor(
    type: StructuredQueryDefinitionType,
    fragment: QueryDefinitionFragment,
    cached: CachedQuery,
  ) {
    super('query_definition', fragment);
    this.type = type;
    this.#cached = cached;
  }

  /**
   * Passes the kept lowerings and the kept query node to `mark`. The
   * fragment, the expression and the walk are authored data.
   */
  override markInterned(mark: InternedMark): void {
    this.#lowerings?.markInterned(mark);
    mark.value(this.#query);
  }

  /** The cached builders of the table that holds the query nodes the definition lowers to. */
  get cached(): CachedQuery {
    return this.#cached;
  }

  /**
   * The query expression that the definition runs, which `derive` returns.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result, which depends on the fragment alone. The definition node
   * owns it.
   */
  expression(derive: (definition: QueryDefinitionNode) => AnyQueryExpression): AnyQueryExpression {
    this.recordCall('expression', this.#expression !== undefined);
    return (this.#expression ??= derive(this));
  }

  /**
   * The walk of the definition's query expression, which `compute` returns.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result, which depends on the fragment alone. The definition node
   * owns it.
   */
  walk(
    compute: (definition: QueryDefinitionNode) => WalkQueryExpressionsResult,
  ): WalkQueryExpressionsResult {
    this.recordCall('walk', this.#walk !== undefined);
    return (this.#walk ??= compute(this));
  }

  /**
   * The lowerings of the skeleton that every reconstruction of the query
   * shares, which `build` returns for the dialect of `forms`.
   *
   * This is a cache of one entry. Its key is the dialect's name, and a read
   * under another name throws and replaces nothing. The definition node owns
   * it.
   *
   * @throws KeptByOtherDialectError when the node keeps lowerings built in another dialect.
   */
  lowerings(
    forms: LoweringForms,
    build: (definition: QueryDefinitionNode, forms: LoweringForms) => AuthoredLowerings,
  ): AuthoredLowerings {
    const kept = this.#lowerings;
    if (kept !== undefined && kept.dialect !== forms.dialect.name) {
      throw new KeptByOtherDialectError(kept.dialect, forms.dialect.name);
    }
    this.recordCall('lowerings', kept !== undefined);
    return kept ?? (this.#lowerings = build(this, forms));
  }

  /**
   * The query that a pipeline runs for the definition, which `build` returns.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result, which depends on the fragment alone. The definition node
   * owns it.
   */
  query(
    build: (definition: QueryDefinitionNode) => AuthoredStructuredQueryNode,
  ): AuthoredStructuredQueryNode {
    this.recordCall('query', this.#query !== undefined);
    return (this.#query ??= build(this));
  }
}

/** A module-level definition that is the shape of the queries its module builds. */
export interface QueryShape {
  readonly shape: QueryDefinitionNode;
}

/**
 * The definition that a query node reads:
 * - `definition`: the node runs the definition's expression and reads the
 *   definition's walk and lowerings.
 * - `shape`: the node runs its own expression and keeps its own walk. Its
 *   module makes the skeleton of that walk equal to the shape's, and the node
 *   reads the shape's lowerings.
 */
export type QueryOrigin = { readonly definition: QueryDefinitionNode } | QueryShape;
