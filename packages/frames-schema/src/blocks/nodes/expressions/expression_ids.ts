/**
 * Every expression id, as a runtime list.
 *
 * A dependency-free leaf on purpose: the schema layer needs to enumerate ids
 * while *building* the expression graph (to compute which ids a slot admits),
 * which it cannot do from the `Expression` union without importing the very
 * schemas it is helping to construct. `index.ts` pins this list against
 * `Keys<Expression>`, so the two can never drift.
 */
export const EXPR_IDS = [
  '@expr/_derive',
  '@expr/_fn',
  '@expr/autocomplete',
  '@expr/baseline',
  '@expr/case',
  '@expr/cel',
  '@expr/changes',
  '@expr/color',
  '@expr/combine_latest',
  '@expr/command',
  '@expr/concat',
  '@expr/context',
  '@expr/context_state',
  '@expr/data_table',
  '@expr/densify',
  '@expr/derive',
  '@expr/merge_map',
  '@expr/empty_table',
  '@expr/filter',
  '@expr/from_arrays',
  '@expr/from_arrow',
  '@expr/from_columns',
  '@expr/from_connectors',
  '@expr/from_csv',
  '@expr/from_expression_json',
  '@expr/from_json',
  '@expr/from_resources',
  '@expr/from_rows',
  '@expr/from_secrets',
  '@expr/from_settings',
  '@expr/from_templates',
  '@expr/from_view_measures',
  '@expr/from_view_tables',
  '@expr/from_workflows',
  '@expr/get',
  '@expr/get_context',
  '@expr/grouping_set',
  '@expr/handlebars',
  '@expr/json_parse',
  '@expr/literal',
  '@expr/local_state',
  '@expr/map',
  '@expr/nest',
  '@expr/object',
  '@expr/paired_query',
  '@expr/pipeline',
  '@expr/query',
  '@expr/struct/query',
  '@expr/range_query',
  '@expr/raw',
  '@expr/resolve',
  '@expr/scalar',
  '@expr/secret',
  '@expr/spread',
  '@expr/pick',
  '@expr/omit',
  '@expr/state',
  '@expr/timerange',
  '@expr/timeseries_query',
  '@expr/unbound_query',
  '@expr/unnest',
  '@expr/url_state',
  '@expr/use',
  '@expr/use_lazy',
  '@expr/workflow_state',
] as const;

export type ExprId = (typeof EXPR_IDS)[number];

/**
 * Every expression-operator id — the pipeline-step vocabulary. Pinned against
 * the `ExpressionOperator` union in `index.ts` the same way {@link EXPR_IDS}
 * pins `Expression`. `@expr/set_context` is the one operator-only id: it has
 * no standalone form, so it appears here and not in {@link EXPR_IDS}.
 */
export const OPERATOR_EXPR_IDS = [
  '@expr/context',
  '@expr/_derive',
  '@expr/_fn',
  '@expr/baseline',
  '@expr/cel',
  '@expr/changes',
  '@expr/color',
  '@expr/densify',
  '@expr/derive',
  '@expr/grouping_set',
  '@expr/handlebars',
  '@expr/merge_map',
  '@expr/filter',
  '@expr/json_parse',
  '@expr/map',
  '@expr/nest',
  '@expr/pipeline',
  '@expr/query',
  '@expr/range_query',
  '@expr/set_context',
  '@expr/timeseries_query',
  '@expr/unbound_query',
  '@expr/unnest',
  '@expr/set_workflow_state',
  '@expr/use',
  '@expr/use_lazy',
] as const;

export type OperatorExprId = (typeof OPERATOR_EXPR_IDS)[number];

/**
 * Expressions that exist only for runtime/compiler use and cannot be written in
 * a document: `@expr/_fn` and `@expr/_derive` carry a JS callback, `@expr/raw`
 * a live Observable. Each says so at its declaration; excluding them here keeps
 * them out of every authored-facing id list a slot emits.
 */
const PROGRAMMATIC_EXPR_IDS: readonly ExprId[] = ['@expr/_derive', '@expr/_fn', '@expr/raw'];

/** The ids an author can actually write — what a slot's `propertyNames` lists. */
export const AUTHORED_EXPR_IDS = EXPR_IDS.filter((id) => !PROGRAMMATIC_EXPR_IDS.includes(id));
