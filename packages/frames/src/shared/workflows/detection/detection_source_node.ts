import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import type { QueryBuilder, QueryRelationNode, QuerySyntaxNode } from '@noemata/sql/query_node.ts';
import { InternedObjectNode, type InternedObjectParts } from '@noemata/sql/interned_object_node.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type { ContextSlotValue } from '@noemata/sql/query_template_slot.ts';
import { isExpression, type AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { ExpressionStructuredQuery } from '@noemata/frames-schema/blocks/nodes/expressions/query/expression_structured_query.ts';
import type { TaggedQuery } from '@noemata/frames-schema/blocks/nodes/expressions/query/tagged_query.ts';
import type { DetectionSource } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import { loweringForms } from '../../blocks/nodes/expressions/query/authored_structured_query_node.ts';
import {
  lowerAuthoredRelation,
  type AuthoredRelation,
} from '../../blocks/nodes/expressions/query/lower_query_expression.ts';
import {
  NODE_QUERY_SOURCE,
  NODE_QUERY_SOURCE_RELATION,
  type NodeQueryLevel,
} from '../../blocks/nodes/expressions/query/node_query.ts';

/**
 * A detection's authored source: table text, an expression the statement
 * reads as an external table, or a structured sub-query.
 */
export type DetectionSourceBody =
  | { readonly table: QuerySyntaxNode<'relation'> }
  | { readonly expression: AbstractExpression }
  | { readonly query: ExpressionStructuredQuery };

/** No levels or tables, for a source that is not a sub-query. */
const NO_LEVELS: readonly NodeQueryLevel[] = [];

/**
 * The relation a detection reads its source through under one dialect. A
 * view table or table is its relation text, an expression is the external
 * table under {@link NODE_QUERY_SOURCE}, and a structured sub-query is a
 * template whose levels a run binds with their render contexts.
 */
export class DetectionSourceRelation implements InternedHolder {
  /** The sub-query's levels, with the sub-query's own parent `null`; none for another source. */
  readonly levels: readonly NodeQueryLevel[];
  /** The expressions the relation reads as external tables. */
  readonly tables: ReadonlyArray<readonly [string, AbstractExpression]>;
  /** The relation of a source without levels, or `null` for a sub-query. */
  readonly #relation: QueryRelationNode | null;
  /** The sub-query lowered for the dialect, or `null` for another source. */
  readonly #query: AuthoredRelation | null;

  constructor(
    shape:
      | {
          relation: QueryRelationNode;
          tables: ReadonlyArray<readonly [string, AbstractExpression]>;
        }
      | { query: AuthoredRelation },
  ) {
    if ('relation' in shape) {
      this.levels = NO_LEVELS;
      this.tables = shape.tables;
      this.#relation = shape.relation;
      this.#query = null;
      return;
    }
    this.levels = shape.query.levels;
    this.tables = shape.query.tables;
    this.#relation = null;
    this.#query = shape.query;
  }

  /**
   * Passes the relation, or the lowering of the query, to `mark`. The levels
   * hold tags and options, and the tables are authored expressions.
   */
  markInterned(mark: InternedMark): void {
    if (this.#relation !== null) {
      mark.node(this.#relation);
    }
    this.#query?.markInterned(mark);
  }

  /** The relation, given the render contexts of {@link levels}. */
  relation(contexts: readonly ContextSlotValue[]): QueryRelationNode {
    return this.#query === null ? this.#relation! : this.#query.bind(contexts);
  }
}

/** The external table an expression source binds. */
type SourceTables = ReadonlyArray<readonly [string, AbstractExpression]>;

/**
 * A detection's authored source as a node. Table text is the document's
 * interned relation syntax, and the relation of a table or expression
 * source is built with the node, since no dialect changes it; a sub-query
 * is lowered for a dialect on each {@link DetectionSourceNode.relation}
 * call. A detection node builds it with the builders of its document
 * (`build.object`), so detections with the same source share one node.
 */
export class DetectionSourceNode extends InternedObjectNode<
  'detection_source',
  DetectionSourceBody
> {
  static override readonly internedKind = 'detection_source';
  /** The relation of a table or expression source, or the sub-query a dialect lowers. */
  readonly #source:
    { readonly relation: DetectionSourceRelation } | { readonly query: ExpressionStructuredQuery };

  constructor(parts: InternedObjectParts<DetectionSourceBody>) {
    super(DetectionSourceNode.internedKind, parts);
    const { body } = parts;
    if ('table' in body) {
      this.#source = {
        relation: new DetectionSourceRelation({ relation: body.table, tables: [] }),
      };
    } else if ('expression' in body) {
      const tables: SourceTables = [[NODE_QUERY_SOURCE, body.expression]];
      this.#source = {
        relation: new DetectionSourceRelation({ relation: NODE_QUERY_SOURCE_RELATION, tables }),
      };
    } else {
      this.#source = { query: body.query };
    }
  }

  /** Passes the table leaf of the body and the relation of the source to `mark`. The other bodies are authored data. */
  override markInterned(mark: InternedMark): void {
    const source = this.#source;
    if ('relation' in source) {
      source.relation.markInterned(mark);
    }
  }

  /**
   * The relation under `dialect`. Throws a `DetectionConfigError` for a
   * sub-query that holds SQL text levels or expressions in value positions.
   */
  relation(dialect: QueryDialect, build: QueryBuilder): DetectionSourceRelation {
    const source = this.#source;
    if ('relation' in source) {
      return source.relation;
    }
    const query = lowerAuthoredRelation(
      { query: source.query } as TaggedQuery,
      loweringForms(dialect),
      build,
    );
    if (query === null) {
      throw new DetectionConfigError(
        'a structured detection source cannot hold SQL text levels or expressions in value positions; read such a source through `@expr/query`.',
      );
    }
    return new DetectionSourceRelation({ query });
  }
}

/** The node of `source`. */
export function detectionSourceNode(
  build: QueryBuilder,
  source: DetectionSource,
): DetectionSourceNode {
  if (typeof source === 'string') {
    return build.object(DetectionSourceNode, { table: build.syntax.relation(source) });
  }
  if (isExpression(source)) {
    return build.object(DetectionSourceNode, { expression: source });
  }
  return build.object(DetectionSourceNode, { query: source as ExpressionStructuredQuery });
}
