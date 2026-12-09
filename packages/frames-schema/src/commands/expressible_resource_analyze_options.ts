import { ts, type Schema } from '@noemata/tinyschema';
import { asExpressibleSchema } from '../blocks/nodes/expressible.ts';
import { COMMAND_PROGRESS_FIELD, type CommandArguments } from './command_arguments.ts';
import {
  RESOURCE_ANALYZE_OPTION_FIELDS,
  type ResourceAnalyzeOptions,
} from './resource_analyze_spec.ts';

/**
 * {@link ResourceAnalyzeOptions} for `@expr/command`, with each option
 * authored as a literal or expression. When an expression for `demands` or
 * `executions` resolves to a table, `@expr/command` passes its rows as
 * objects.
 */
export const expressibleResourceAnalyzeOptionsSchema: Schema<
  CommandArguments<ResourceAnalyzeOptions>
> = ts.exact<CommandArguments<ResourceAnalyzeOptions>>()(
  ts.object(
    {
      demands: asExpressibleSchema(
        'ExpressibleResourceAnalyzeDemands',
        RESOURCE_ANALYZE_OPTION_FIELDS.demands,
      ),
      executions: asExpressibleSchema(
        'ExpressibleResourceAnalyzeExecutions',
        RESOURCE_ANALYZE_OPTION_FIELDS.executions,
      ),
      window: asExpressibleSchema(
        'ExpressibleResourceAnalyzeWindow',
        RESOURCE_ANALYZE_OPTION_FIELDS.window,
      ),
      reference_time: asExpressibleSchema(
        'ExpressibleResourceAnalyzeReferenceTime',
        RESOURCE_ANALYZE_OPTION_FIELDS.reference_time,
      ),
      resource_refs: asExpressibleSchema(
        'ExpressibleResourceAnalyzeResourceRefs',
        RESOURCE_ANALYZE_OPTION_FIELDS.resource_refs,
      ),
      resources: asExpressibleSchema(
        'ExpressibleResourceAnalyzeResources',
        RESOURCE_ANALYZE_OPTION_FIELDS.resources,
      ),
      include_disabled: asExpressibleSchema(
        'ExpressibleResourceAnalyzeIncludeDisabled',
        RESOURCE_ANALYZE_OPTION_FIELDS.include_disabled,
      ),
      by: asExpressibleSchema('ExpressibleResourceAnalyzeBy', RESOURCE_ANALYZE_OPTION_FIELDS.by),
      revision: asExpressibleSchema(
        'ExpressibleResourceAnalyzeRevision',
        RESOURCE_ANALYZE_OPTION_FIELDS.revision,
      ),
      ...COMMAND_PROGRESS_FIELD,
    },
    { additionalProperties: false },
  ),
);
