import type { Definition, Schema } from '@noemata/tinyschema';
import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type {
  DynamicStructuredQuery,
  DynamicStructuredQueryOperator,
  DynamicStructuredSelect,
  QueryTableExpression,
} from '@noemata/sql/structured_query.ts';
import {
  createStructuredQueryClauseSchemas,
  createStructuredQueryOperatorSchema,
  createStructuredQuerySchema,
  queryTableExpressionSchema,
} from '@noemata/sql/structured_query.ts';
import { isDefinitionSchema, ts } from '@noemata/tinyschema';
import { asExpressibleSchema, expressionShape } from '../../expressible.ts';
import { expressionValuesDefinition } from '../expression_values.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import { expressionSchema, type Expression } from '../index.ts';
import { taggedQuerySchema, type TaggedQuery } from './tagged_query.ts';

/** Schema-bound subset of {@link ExpressionStructuredQuery} — no node arm. */
type AuthoredExpressionStructuredQuery = DynamicStructuredQuery<
  TaggedQuery | Expression,
  Expression
>;

/** Schema-bound subset of {@link ExpressionStructuredQueryOperator} — no node arm. */
type AuthoredExpressionStructuredQueryOperator = DynamicStructuredQueryOperator<
  TaggedQuery | Expression,
  Expression
>;

/**
 * Structured query body used by frame expressions. Nested query positions
 * accept tagged queries or expressions; value positions also accept composed
 * query nodes. Authored JSON cannot contain query nodes.
 */
export type ExpressionStructuredQuery = DynamicStructuredQuery<
  TaggedQuery | Expression,
  Expression,
  QueryExpressionNode
>;

/** The select level of {@link ExpressionStructuredQuery}, for code that composes one. */
export type ExpressionStructuredSelect = DynamicStructuredSelect<
  TaggedQuery | Expression,
  Expression,
  QueryExpressionNode
>;

/**
 * A relation written inline: a table name, a table function call as text or as
 * `{ table_function }`, or a tagged query.
 */
export type QueryRelationValue = QueryTableExpression | TaggedQuery;

// Lazy: the tagged query schema is part of the expression/query import cycle.
export const queryRelationValueSchema: Definition<QueryRelationValue> = blocksDocument.def(
  'QueryRelationValue',
  ts.lazy((): Schema<QueryRelationValue> =>
    ts.oneOf([queryTableExpressionSchema, taggedQuerySchema]),
  ),
);

/**
 * A relation position (`from`, a `union_all` arm, a join target's `from`): a
 * {@link QueryRelationValue} or an expression. The query reads table data from
 * an expression as an external table. It reads any other value the same as
 * that value written inline.
 */
const expressibleQueryRelationSchema = asExpressibleSchema(
  'ExpressibleQueryRelation',
  queryRelationValueSchema,
);

/** The clause schemas of {@link ExpressionStructuredQuery}, whose value and relation positions accept expressions. */
export const expressionQueryClauses = {
  ...createStructuredQueryClauseSchemas((name, literal) =>
    queryValueSlotSchema(`Expression${name}`, literal),
  ),
  relation: expressibleQueryRelationSchema,
};
// Defer expression-schema access across the expression/query import cycle.
const nestedQuerySchema = ts.lazy(() => ts.oneOf([taggedQuerySchema, expressionSchema]));

export const expressionStructuredQuerySchema = ts.exact<AuthoredExpressionStructuredQuery>()(
  blocksDocument.def(
    'ExpressionStructuredQuery',
    createStructuredQuerySchema<TaggedQuery | Expression, Expression>(
      nestedQuerySchema,
      expressionQueryClauses,
    ),
  ),
) as Definition<ExpressionStructuredQuery>;

/**
 * The operator form of {@link ExpressionStructuredQuery}: no `from` — the
 * pipeline injects the incoming value as the driving relation, and `as` (join
 * case only) aliases it so the `on` predicate can qualify its columns.
 */
export type ExpressionStructuredQueryOperator = DynamicStructuredQueryOperator<
  TaggedQuery | Expression,
  Expression,
  QueryExpressionNode
>;

export const expressionStructuredQueryOperatorSchema =
  ts.exact<AuthoredExpressionStructuredQueryOperator>()(
    blocksDocument.def(
      'ExpressionStructuredQueryOperator',
      createStructuredQueryOperatorSchema<TaggedQuery | Expression, Expression>(
        nestedQuerySchema,
        expressionQueryClauses,
      ),
    ),
  ) as Definition<ExpressionStructuredQueryOperator>;

/** Preserves SQL positions inside polymorphic branches, including clauses with nested expressions. */
function queryValueSlotSchema(name: string, literal: Schema): Schema {
  const value = isDefinitionSchema(literal)
    ? literal
    : blocksDocument.def(`${name}Literal`, literal);
  const slot: Schema = blocksDocument.def(
    name,
    ts.ifThenElse(
      ts.lazy(() => expressionShape),
      ts.lazy(() =>
        ts.allOf([
          expressionSchema,
          expressionValuesDefinition(
            (schema) => blocksDocument.def(`${name}Values`, schema),
            value,
            slot,
          ),
        ]),
      ),
      value,
    ),
  );
  return slot;
}
