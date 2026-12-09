import type { Keys } from '@noemata/std-types/keys.ts';
import type { Definition } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { Table } from '@noemata/table/table.ts';
import type { ScalarValue } from '@noemata/table/scalar.ts';
import { blocksDocument } from '../../../schema_documents.ts';
import { secretInputSchema, type SecretInput } from '../../../secrets/secret_definition.ts';
import {
  exprSetWorkflowStateOperatorSchema,
  type ExprSetWorkflowStateOperator,
} from './set_workflow_state/set_workflow_state_schema.ts';
import type { ExprGet } from './get/get_schema.ts';
import { exprGetSchema } from './get/get_schema.ts';
import type { ExprAutocomplete } from './autocomplete/autocomplete_schema.ts';
import { exprAutocompleteSchema } from './autocomplete/autocomplete_schema.ts';
import type { ExprCEL, ExprCELOperator } from './cel/cel_schema.ts';
import { exprCELOperatorSchema, exprCELSchema } from './cel/cel_schema.ts';
import type { ExprBaseline, ExprBaselineOperator } from './baseline/baseline_schema.ts';
import { exprBaselineOperatorSchema, exprBaselineSchema } from './baseline/baseline_schema.ts';
import type { ExprChanges, ExprChangesOperator } from './changes/changes_schema.ts';
import { exprChangesOperatorSchema, exprChangesSchema } from './changes/changes_schema.ts';
import type { ExprCombineLatest } from './combine_latest/combine_latest_schema.ts';
import { exprCombineLatestSchema } from './combine_latest/combine_latest_schema.ts';
import type { ExprConcat } from './concat/concat_schema.ts';
import { exprConcatSchema } from './concat/concat_schema.ts';
import type { ExprDeriveFn, ExprDeriveFnOperator } from './_derive/_derive_schema.ts';
import { exprDeriveFnOperatorSchema, exprDeriveFnSchema } from './_derive/_derive_schema.ts';
import type { ExprFn, ExprFnOperator } from './_fn/_fn_schema.ts';
import { exprFnOperatorSchema, exprFnSchema } from './_fn/_fn_schema.ts';
import {
  exprContextSchema,
  exprContextOperatorSchema,
  type ExprContextOperator,
  type ExprContext,
} from './context/context_schema.ts';
import {
  exprContextStateSchema,
  type ExprContextState,
} from './context_state/context_state_schema.ts';
import { exprDataTableSchema, type ExprDataTable } from './data_table/data_table_schema.ts';
import {
  exprFromArraysSchema,
  type ExprFromArrays,
} from './table_factory_expressions/from_arrays/from_arrays_schema.ts';
import {
  exprFromArrowSchema,
  type ExprFromArrow,
} from './table_factory_expressions/from_arrow/from_arrow_schema.ts';
import {
  exprFromColumnsSchema,
  type ExprFromColumns,
} from './table_factory_expressions/from_columns/from_columns_schema.ts';
import {
  exprFromCSVSchema,
  type ExprFromCSV,
} from './table_factory_expressions/from_csv/from_csv_schema.ts';
import {
  exprFromJSONSchema,
  type ExprFromJSON,
} from './table_factory_expressions/from_json/from_json_schema.ts';
import {
  exprFromRowsSchema,
  type ExprFromRows,
} from './table_factory_expressions/from_rows/from_rows_schema.ts';
import type { ExprDensifyOperator, ExprDensify } from './densify/densify_schema.ts';
import { exprDensifyOperatorSchema, exprDensifySchema } from './densify/densify_schema.ts';
import type { ExprDerive, ExprDeriveOperator } from './derive/derive_schema.ts';
import { exprDeriveOperatorSchema, exprDeriveSchema } from './derive/derive_schema.ts';
import type { ExprMergeMap, ExprMergeMapOperator } from './merge_map/merge_map_schema.ts';
import { exprMergeMapOperatorSchema, exprMergeMapSchema } from './merge_map/merge_map_schema.ts';
import type { ExprFilterOperator, ExprFilter } from './filter/filter_schema.ts';
import { exprFilterOperatorSchema, exprFilterSchema } from './filter/filter_schema.ts';
import type { ExprGetContext } from './get_context/get_context_schema.ts';
import { exprGetContextSchema } from './get_context/get_context_schema.ts';
import type { ExprJsonParse, ExprJsonParseOperator } from './json_parse/json_parse_schema.ts';
import type { ExprFromExpressionJSON } from './from_expression_json/from_expression_json_schema.ts';
import { exprFromExpressionJSONSchema } from './from_expression_json/from_expression_json_schema.ts';
import {
  exprJsonParseOperatorSchema,
  exprJsonParseSchema,
} from './json_parse/json_parse_schema.ts';
import type { ExprMap, ExprMapOperator } from './map/map_schema.ts';
import { exprMapOperatorSchema, exprMapSchema } from './map/map_schema.ts';
import type { ExprNest, ExprNestOperator } from './nest/nest_schema.ts';
import { exprNestOperatorSchema, exprNestSchema } from './nest/nest_schema.ts';
import type { ExprLiteral } from './literal/literal_schema.ts';
import { exprLiteralSchema } from './literal/literal_schema.ts';
import type { ExprObject } from './object/object_schema.ts';
import { exprObjectSchema } from './object/object_schema.ts';
import type { ExprSpread } from './spread/spread_schema.ts';
import { exprSpreadSchema } from './spread/spread_schema.ts';
import type { ExprPick } from './pick/pick_schema.ts';
import { exprPickSchema } from './pick/pick_schema.ts';
import type { ExprOmit } from './omit/omit_schema.ts';
import { exprOmitSchema } from './omit/omit_schema.ts';
import {
  exprPipelineOperatorSchema,
  exprPipelineSchema,
  type ExprPipeline,
  type ExprPipelineOperator,
} from './pipeline/pipeline_schema.ts';
import {
  exprSetContextOperatorSchema,
  type ExprSetContextOperator,
} from './set_context/set_context_schema.ts';
import type { ExprQuery, ExprQueryOperator } from './query/query_schema.ts';
import { exprQueryOperatorSchema, exprQuerySchema } from './query/query_schema.ts';
import type { ExprEmptyTable } from './empty_table/empty_table_schema.ts';
import { exprEmptyTableSchema } from './empty_table/empty_table_schema.ts';
import {
  exprFromConnectorsSchema,
  type ExprFromConnectors,
} from './from_connectors/from_connectors_schema.ts';
import {
  exprFromViewMeasuresSchema,
  type ExprFromViewMeasures,
} from './from_view_measures/from_view_measures_schema.ts';
import {
  exprFromViewTablesSchema,
  type ExprFromViewTables,
} from './from_view_tables/from_view_tables_schema.ts';
import { exprFromSecretsSchema, type ExprFromSecrets } from './from_secrets/from_secrets_schema.ts';
import {
  exprFromSettingsSchema,
  type ExprFromSettings,
} from './from_settings/from_settings_schema.ts';
import {
  exprFromTemplatesSchema,
  type ExprFromTemplates,
} from './from_templates/from_templates_schema.ts';
import {
  exprFromResourcesSchema,
  type ExprFromResources,
} from './from_resources/from_resources_schema.ts';
import {
  exprFromWorkflowsSchema,
  type ExprFromWorkflows,
} from './from_workflows/from_workflows_schema.ts';
import type { ExprWorkflowState } from './workflow_state/workflow_state_schema.ts';
import { exprWorkflowStateSchema } from './workflow_state/workflow_state_schema.ts';
import type { ExprPairedQuery } from './query/paired_query_schema.ts';
import { exprPairedQuerySchema } from './query/paired_query_schema.ts';
import type { ExprRangeQuery, ExprRangeQueryOperator } from './query/range_query_schema.ts';
import { exprRangeQueryOperatorSchema, exprRangeQuerySchema } from './query/range_query_schema.ts';
import type {
  ExprTimeseriesQuery,
  ExprTimeseriesQueryOperator,
} from './query/timeseries_query_schema.ts';
import {
  exprTimeseriesQueryOperatorSchema,
  exprTimeseriesQuerySchema,
} from './query/timeseries_query_schema.ts';
import type { ExprUnboundQuery, ExprUnboundQueryOperator } from './query/unbound_query_schema.ts';
import {
  exprUnboundQueryOperatorSchema,
  exprUnboundQuerySchema,
} from './query/unbound_query_schema.ts';
import type { ExprRaw } from './raw/raw_schema.ts';
import { exprRawSchema } from './raw/raw_schema.ts';
import type { ExprResolve } from './resolve/resolve_schema.ts';
import type { ExprStructQuery } from './struct_query/struct_query_schema.ts';
import { exprStructQuerySchema } from './struct_query/struct_query_schema.ts';
import { exprResolveSchema } from './resolve/resolve_schema.ts';
import { exprScalarSchema, type ExprScalar } from './scalar/scalar_schema.ts';
import { exprStateSchema, type ExprState } from './state/state_schema.ts';
import { exprUrlStateSchema, type ExprUrlState } from './url_state/url_state_schema.ts';
import { exprLocalStateSchema, type ExprLocalState } from './local_state/local_state_schema.ts';
import type { ExprCase } from './case/case_schema.ts';
import { exprCaseSchema } from './case/case_schema.ts';
import type { ExprColor, ExprColorOperator } from './color/color_schema.ts';
import { exprCommandSchema, type ExprCommand } from './command/command_schema.ts';
import { exprColorOperatorSchema, exprColorSchema } from './color/color_schema.ts';
import type { ExprHandlebars, ExprHandlebarsOperator } from './handlebars/handlebars_schema.ts';
import {
  exprHandlebarsOperatorSchema,
  exprHandlebarsSchema,
} from './handlebars/handlebars_schema.ts';
import type { ExprTimerange } from './timerange/timerange_schema.ts';
import { exprTimerangeSchema } from './timerange/timerange_schema.ts';
import type {
  ExprGroupingSet,
  ExprGroupingSetOperator,
} from './grouping_set/grouping_set_schema.ts';
import {
  exprGroupingSetOperatorSchema,
  exprGroupingSetSchema,
} from './grouping_set/grouping_set_schema.ts';
import type { ExprUnnest, ExprUnnestOperator } from './unnest/unnest_schema.ts';
import { exprUnnestOperatorSchema, exprUnnestSchema } from './unnest/unnest_schema.ts';
import type {
  ExprUse,
  ExprUseLazy,
  ExprUseLazyOperator,
  ExprUseOperator,
} from './use/use_schema.ts';
import {
  exprUseLazyOperatorSchema,
  exprUseLazySchema,
  exprUseOperatorSchema,
  exprUseSchema,
} from './use/use_schema.ts';
import type {
  ExprId,
  ExprId as ExprIdFromList,
  OperatorExprId as OperatorExprIdFromList,
} from './expression_ids.ts';

/**
 * Admit `TVariants` only where an expression producing `TOutput` could inhabit
 * `T` — the type-level counterpart of the schema layer's `jsonTypesOverlap`
 * (see `expression_output.ts`), and deliberately the same test: overlap, not
 * containment. `@expr/scalar` stays legal in an `Expressible<Size>` because a
 * `Size` is a scalar, while `@expr/query` does not, because a `Table` and a
 * `Size` have nothing in common.
 *
 * `Extract` is what makes it an overlap test on a *union* `T`: an
 * `Expressible<string | Block>` admits `@expr/object`, because one arm of the
 * slot is an object, exactly as `jsonTypesOf` reports both `string` and
 * `object` for it. The `unknown extends T` arm covers the unconstrained slot,
 * where every expression is admitted and `Expression<unknown>` is the full
 * union.
 */
type Admits<T, TOutput, TVariants> = unknown extends T
  ? TVariants
  : [Extract<T, TOutput>] extends [never]
    ? [TOutput] extends [T]
      ? TVariants
      : never
    : TVariants;

/**
 * Union of all known expression types, as a function of the value type of the
 * position it sits in. Extend this as new expression types are added.
 *
 * `Expression<T>` mirrors what the JSON Schema does for an `Expressible<T>`
 * slot, so a prop's type checks what an expression carries rather than stopping
 * at its outer shape: an `@expr/case` in a `size` has `Size` branches, and an
 * `@expr/query` there is not an `Expression<Size>` at all. `EXPRESSION_OUTPUTS`
 * is the shared classification behind both — polymorphic variants take `T`,
 * opaque ones are listed unconditionally, and the rest are gated by
 * {@link Admits}.
 *
 * `Expression` with no argument is the full union, unchanged.
 */
export type Expression<T = unknown> =
  | SecretInput
  | ExprLiteral<T>
  | ExprState<T>
  | ExprUrlState<T>
  | ExprLocalState<T>
  | ExprWorkflowState<T>
  | ExprCase<T>
  | ExprResolve<T>
  | ExprContext
  | ExprHandlebars
  | ExprGetContext
  | ExprContextState
  | ExprGet
  | ExprCEL
  | ExprJsonParse
  | ExprFromExpressionJSON
  | ExprUse
  | ExprUseLazy
  // Programmatic-only (a JS callback, a live Observable). The schema keeps them
  // out of every authored position; the type layer cannot, since `asExpression`
  // builds an `@expr/raw` to inject an Observable into an arbitrary slot.
  | ExprRaw
  | ExprFn
  | ExprDeriveFn
  | Admits<T, readonly unknown[], ExprAutocomplete | ExprCombineLatest | ExprConcat>
  | Admits<T, object, ExprObject | ExprSpread | ExprPick | ExprOmit | ExprTimerange>
  | Admits<T, ScalarValue, ExprScalar>
  | Admits<T, string | readonly unknown[] | object, ExprStructQuery>
  | Admits<
      T,
      Table,
      | ExprQuery
      | ExprPairedQuery
      | ExprRangeQuery
      | ExprUnboundQuery
      | ExprTimeseriesQuery
      | ExprDataTable
      | ExprFromArrays
      | ExprFromArrow
      | ExprFromColumns
      | ExprFromConnectors
      | ExprFromViewMeasures
      | ExprFromViewTables
      | ExprFromCSV
      | ExprFromJSON
      | ExprFromResources
      | ExprFromRows
      | ExprFromSecrets
      | ExprFromSettings
      | ExprFromTemplates
      | ExprEmptyTable
      | ExprFromWorkflows
      | ExprPipeline
      | ExprBaseline
      | ExprChanges
      | ExprColor
      | ExprCommand
      | ExprDensify
      | ExprDerive
      | ExprMergeMap
      | ExprMap
      | ExprFilter
      | ExprUnnest
      | ExprNest
      | ExprGroupingSet
    >;

/**
 * Union of expression operators — the pipeline-step variants of
 * operator-flavored expressions. Source-less props inherit the incoming value;
 * standalone source forms override it. State writes and scope steps are restricted
 * to their enclosing workflow or pipeline.
 */
export type ExpressionOperator =
  | ExprContextOperator
  | ExprUseOperator
  | ExprUseLazyOperator
  | ExprBaselineOperator
  | ExprChangesOperator
  | ExprColorOperator
  | ExprDensifyOperator
  | ExprDeriveOperator
  | ExprMergeMapOperator
  | ExprMapOperator
  | ExprFilterOperator
  | ExprUnnestOperator
  | ExprNestOperator
  | ExprGroupingSetOperator
  | ExprCELOperator
  | ExprHandlebarsOperator
  | ExprJsonParseOperator
  | ExprFnOperator
  | ExprDeriveFnOperator
  | ExprPipelineOperator
  | ExprQueryOperator
  | ExprRangeQueryOperator
  | ExprSetContextOperator
  | ExprTimeseriesQueryOperator
  | ExprUnboundQueryOperator
  | ExprSetWorkflowStateOperator;

export type { ExprId };

/**
 * Pins the leaf `EXPR_IDS` list against the union it enumerates: adding an
 * expression variant without listing its id (or vice versa) fails to compile
 * here rather than silently narrowing what a slot admits.
 */
type AssertExprIdsMatchUnion = [Keys<Expression>] extends [ExprIdFromList]
  ? [ExprIdFromList] extends [Keys<Expression>]
    ? true
    : ['missing from the Expression union', Exclude<ExprIdFromList, Keys<Expression>>]
  : ['missing from EXPR_IDS', Exclude<Keys<Expression>, ExprIdFromList>];

const _assertExprIdsMatchUnion: AssertExprIdsMatchUnion = true;
void _assertExprIdsMatchUnion;

/** The operator-id analogue of the pin above. */
type AssertOperatorIdsMatchUnion = [Keys<ExpressionOperator>] extends [OperatorExprIdFromList]
  ? [OperatorExprIdFromList] extends [Keys<ExpressionOperator>]
    ? true
    : [
        'missing from the ExpressionOperator union',
        Exclude<OperatorExprIdFromList, Keys<ExpressionOperator>>,
      ]
  : ['missing from OPERATOR_EXPR_IDS', Exclude<Keys<ExpressionOperator>, OperatorExprIdFromList>];

const _assertOperatorIdsMatchUnion: AssertOperatorIdsMatchUnion = true;
void _assertOperatorIdsMatchUnion;

// `ts.taggedUnion` is wrapped in `ts.lazy` so the per-variant
// schemas don't have to be initialised at index.ts body-time. The
// expression-related modules form a cycle —
// `query/expression_structured_query.ts` imports `expressionSchema`
// from here to widen `from:` / `with.cte`, and that import is
// triggered transitively from inside `query/query_schema.ts`'s own
// load. Without the lazy, index.ts's body would call `taggedUnion`
// while `exprQuerySchema` (and friends) were still uninitialised,
// throwing `UnsatisfiableSchemaError`. The lazy defers the union
// build to first use (serialize/validate), by which point every
// per-variant schema is fully resolved.
export const expressionSchema: Definition<Expression> = ts.exact<Expression>()(
  blocksDocument.def(
    'Expression',
    ts.lazy(() =>
      ts.taggedUnion([
        exprLiteralSchema,
        exprStateSchema,
        exprUrlStateSchema,
        exprLocalStateSchema,
        exprWorkflowStateSchema,
        exprHandlebarsSchema,
        exprGetContextSchema,
        exprContextStateSchema,
        exprGetSchema,
        exprAutocompleteSchema,
        exprQuerySchema,
        exprPairedQuerySchema,
        exprRangeQuerySchema,
        exprUnboundQuerySchema,
        exprTimeseriesQuerySchema,
        exprObjectSchema,
        exprSpreadSchema,
        exprPickSchema,
        exprOmitSchema,
        exprCaseSchema,
        exprColorSchema,
        exprCommandSchema,
        exprRawSchema,
        exprResolveSchema,
        exprStructQuerySchema,
        exprTimerangeSchema,
        exprDataTableSchema,
        exprFromArraysSchema,
        exprFromArrowSchema,
        exprFromColumnsSchema,
        exprFromConnectorsSchema,
        exprFromViewMeasuresSchema,
        exprFromViewTablesSchema,
        exprFromCSVSchema,
        exprFromJSONSchema,
        exprFromResourcesSchema,
        exprFromRowsSchema,
        exprFromSecretsSchema,
        exprFromSettingsSchema,
        exprFromTemplatesSchema,
        exprFromWorkflowsSchema,
        exprEmptyTableSchema,
        exprScalarSchema,
        exprContextSchema,
        exprUseSchema,
        exprUseLazySchema,
        exprBaselineSchema,
        exprChangesSchema,
        exprDensifySchema,
        exprDeriveSchema,
        exprMergeMapSchema,
        exprMapSchema,
        exprFilterSchema,
        exprUnnestSchema,
        exprNestSchema,
        exprGroupingSetSchema,
        exprCELSchema,
        exprJsonParseSchema,
        exprFromExpressionJSONSchema,
        exprPipelineSchema,
        exprCombineLatestSchema,
        exprConcatSchema,
        exprFnSchema,
        exprDeriveFnSchema,
        secretInputSchema,
      ]),
    ),
  ),
);

// Recursive union, and lazy for the same init-cycle reason as
// `expressionSchema` above: `exprQueryOperatorSchema` lives in
// `query_schema.ts`, a participant in the expression-module cycle, so an
// eager `taggedUnion` here would read it uninitialised under some module
// entry orders.
export const expressionOperatorSchema: Definition<ExpressionOperator> =
  ts.exact<ExpressionOperator>()(
    blocksDocument.def(
      'ExpressionOperator',
      ts.lazy(() =>
        ts.taggedUnion([
          exprContextOperatorSchema,
          exprBaselineOperatorSchema,
          exprChangesOperatorSchema,
          exprColorOperatorSchema,
          exprDensifyOperatorSchema,
          exprDeriveOperatorSchema,
          exprMergeMapOperatorSchema,
          exprMapOperatorSchema,
          exprFilterOperatorSchema,
          exprUnnestOperatorSchema,
          exprNestOperatorSchema,
          exprGroupingSetOperatorSchema,
          exprCELOperatorSchema,
          exprHandlebarsOperatorSchema,
          exprJsonParseOperatorSchema,
          exprFnOperatorSchema,
          exprDeriveFnOperatorSchema,
          exprPipelineOperatorSchema,
          exprUseOperatorSchema,
          exprUseLazyOperatorSchema,
          exprQueryOperatorSchema,
          exprRangeQueryOperatorSchema,
          exprSetContextOperatorSchema,
          exprSetWorkflowStateOperatorSchema,
          exprTimeseriesQueryOperatorSchema,
          exprUnboundQueryOperatorSchema,
        ]),
      ),
    ),
  );
