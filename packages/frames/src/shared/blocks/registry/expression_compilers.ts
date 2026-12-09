import setWorkflowStateCompiler from '../nodes/expressions/set_workflow_state/set_workflow_state_compiler.ts';
import type { ExpressionInstanceClass } from '../runtime/expressions/expression_instance.ts';
import autocompleteCompiler from '../nodes/expressions/autocomplete/autocomplete_compiler.ts';
import caseCompiler from '../nodes/expressions/case/case_compiler.ts';
import celCompiler from '../nodes/expressions/cel/cel_compiler.ts';
import colorCompiler from '../nodes/expressions/color/color_compiler.ts';
import baselineCompiler from '../nodes/expressions/baseline/baseline_compiler.ts';
import changesCompiler from '../nodes/expressions/changes/changes_compiler.ts';
import combineLatestCompiler from '../nodes/expressions/combine_latest/combine_latest_compiler.ts';
import concatCompiler from '../nodes/expressions/concat/concat_compiler.ts';
import contextCompiler from '../nodes/expressions/context/context_compiler.ts';
import contextStateCompiler from '../nodes/expressions/context_state/context_state_compiler.ts';
import dataTableCompiler from '../nodes/expressions/data_table/data_table_compiler.ts';
import densifyCompiler from '../nodes/expressions/densify/densify_compiler.ts';
import emptyTableCompiler from '../nodes/expressions/empty_table/empty_table_compiler.ts';
import deriveCompiler from '../nodes/expressions/derive/derive_compiler.ts';
import mergeMapCompiler from '../nodes/expressions/merge_map/merge_map_compiler.ts';
import filterCompiler from '../nodes/expressions/filter/filter_compiler.ts';
import getCompiler from '../nodes/expressions/get/get_compiler.ts';
import getContextCompiler from '../nodes/expressions/get_context/get_context_compiler.ts';
import groupingSetCompiler from '../nodes/expressions/grouping_set/grouping_set_compiler.ts';
import jsonParseCompiler from '../nodes/expressions/json_parse/json_parse_compiler.ts';
import fromExpressionJSONCompiler from '../nodes/expressions/from_expression_json/from_expression_json_compiler.ts';
import mapCompiler from '../nodes/expressions/map/map_compiler.ts';
import nestCompiler from '../nodes/expressions/nest/nest_compiler.ts';
import literalCompiler from '../nodes/expressions/literal/literal_compiler.ts';
import deriveFnCompiler from '../nodes/expressions/_derive/_derive_compiler.ts';
import fnCompiler from '../nodes/expressions/_fn/_fn_compiler.ts';
import objectCompiler from '../nodes/expressions/object/object_compiler.ts';
import spreadCompiler from '../nodes/expressions/spread/spread_compiler.ts';
import pickCompiler from '../nodes/expressions/pick/pick_compiler.ts';
import omitCompiler from '../nodes/expressions/omit/omit_compiler.ts';
import pipelineCompiler from '../nodes/expressions/pipeline/pipeline_compiler.ts';
import setContextCompiler from '../nodes/expressions/set_context/set_context_compiler.ts';
import queryCompiler from '../nodes/expressions/query/query_compiler.ts';
import pairedQueryCompiler from '../nodes/expressions/query/paired_query_compiler.ts';
import rangeQueryCompiler from '../nodes/expressions/query/range_query_compiler.ts';
import rawCompiler from '../nodes/expressions/raw/raw_compiler.ts';
import resolveCompiler from '../nodes/expressions/resolve/resolve_compiler.ts';
import structQueryCompiler from '../nodes/expressions/struct_query/struct_query_compiler.ts';
import scalarCompiler from '../nodes/expressions/scalar/scalar_compiler.ts';
import stateCompiler from '../nodes/expressions/state/state_compiler.ts';
import urlStateCompiler from '../nodes/expressions/url_state/url_state_compiler.ts';
import localStateCompiler from '../nodes/expressions/local_state/local_state_compiler.ts';
import handlebarsCompiler from '../nodes/expressions/handlebars/handlebars_compiler.ts';
import timerangeCompiler from '../nodes/expressions/timerange/timerange_compiler.ts';
import timeseriesQueryCompiler from '../nodes/expressions/query/timeseries_query_compiler.ts';
import unboundQueryCompiler from '../nodes/expressions/query/unbound_query_compiler.ts';
import unnestCompiler from '../nodes/expressions/unnest/unnest_compiler.ts';
import useCompiler, { useLazyCompiler } from '../nodes/expressions/use/use_compiler.ts';
import workflowStateCompiler from '../nodes/expressions/workflow_state/workflow_state_compiler.ts';
import fromArraysCompiler from '../nodes/expressions/table_factory_expressions/from_arrays/from_arrays_compiler.ts';
import fromColumnsCompiler from '../nodes/expressions/table_factory_expressions/from_columns/from_columns_compiler.ts';
import fromJSONCompiler from '../nodes/expressions/table_factory_expressions/from_json/from_json_compiler.ts';
import fromRowsCompiler from '../nodes/expressions/table_factory_expressions/from_rows/from_rows_compiler.ts';
import fromConnectorsCompiler from '../nodes/expressions/from_connectors/from_connectors_compiler.ts';
import fromViewMeasuresCompiler from '../nodes/expressions/from_view_measures/from_view_measures_compiler.ts';
import fromViewTablesCompiler from '../nodes/expressions/from_view_tables/from_view_tables_compiler.ts';
import fromSecretsCompiler from '../nodes/expressions/from_secrets/from_secrets_compiler.ts';
import fromSettingsCompiler from '../nodes/expressions/from_settings/from_settings_compiler.ts';
import fromTemplatesCompiler from '../nodes/expressions/from_templates/from_templates_compiler.ts';
import fromResourcesCompiler from '../nodes/expressions/from_resources/from_resources_compiler.ts';
import fromWorkflowsCompiler from '../nodes/expressions/from_workflows/from_workflows_compiler.ts';
import commandCompiler from '../nodes/expressions/command/command_compiler.ts';

export const expressionCompilers = {
  '@expr/autocomplete': autocompleteCompiler,
  '@expr/case': caseCompiler,
  '@expr/cel': celCompiler,
  '@expr/color': colorCompiler,
  '@expr/command': commandCompiler,
  '@expr/baseline': baselineCompiler,
  '@expr/changes': changesCompiler,
  '@expr/combine_latest': combineLatestCompiler,
  '@expr/concat': concatCompiler,
  '@expr/context': contextCompiler,
  '@expr/context_state': contextStateCompiler,
  '@expr/data_table': dataTableCompiler,
  '@expr/empty_table': emptyTableCompiler,
  '@expr/densify': densifyCompiler,
  '@expr/derive': deriveCompiler,
  '@expr/merge_map': mergeMapCompiler,
  '@expr/filter': filterCompiler,
  '@expr/from_arrays': fromArraysCompiler,
  '@expr/from_columns': fromColumnsCompiler,
  '@expr/from_expression_json': fromExpressionJSONCompiler,
  '@expr/from_json': fromJSONCompiler,
  '@expr/from_rows': fromRowsCompiler,
  '@expr/from_connectors': fromConnectorsCompiler,
  '@expr/from_view_measures': fromViewMeasuresCompiler,
  '@expr/from_view_tables': fromViewTablesCompiler,
  '@expr/from_secrets': fromSecretsCompiler,
  '@expr/from_settings': fromSettingsCompiler,
  '@expr/from_templates': fromTemplatesCompiler,
  '@expr/from_resources': fromResourcesCompiler,
  '@expr/from_workflows': fromWorkflowsCompiler,
  '@expr/get': getCompiler,
  '@expr/get_context': getContextCompiler,
  '@expr/grouping_set': groupingSetCompiler,
  '@expr/json_parse': jsonParseCompiler,
  '@expr/map': mapCompiler,
  '@expr/nest': nestCompiler,
  '@expr/literal': literalCompiler,
  '@expr/_fn': fnCompiler,
  '@expr/_derive': deriveFnCompiler,
  '@expr/object': objectCompiler,
  '@expr/pipeline': pipelineCompiler,
  '@expr/set_context': setContextCompiler,
  '@expr/set_workflow_state': setWorkflowStateCompiler,
  '@expr/query': queryCompiler,
  '@expr/struct/query': structQueryCompiler,
  '@expr/paired_query': pairedQueryCompiler,
  '@expr/range_query': rangeQueryCompiler,
  '@expr/raw': rawCompiler,
  '@expr/resolve': resolveCompiler,
  '@expr/scalar': scalarCompiler,
  '@expr/spread': spreadCompiler,
  '@expr/pick': pickCompiler,
  '@expr/omit': omitCompiler,
  '@expr/state': stateCompiler,
  '@expr/url_state': urlStateCompiler,
  '@expr/local_state': localStateCompiler,
  '@expr/handlebars': handlebarsCompiler,
  '@expr/timerange': timerangeCompiler,
  '@expr/timeseries_query': timeseriesQueryCompiler,
  '@expr/unbound_query': unboundQueryCompiler,
  '@expr/unnest': unnestCompiler,
  '@expr/use': useCompiler,
  '@expr/use_lazy': useLazyCompiler,
  '@expr/workflow_state': workflowStateCompiler,
} as const satisfies Record<string, ExpressionInstanceClass>;

export type ExpressionCompilerKey = keyof typeof expressionCompilers;
