import { ts } from '@noemata/tinyschema';
import { asExpressibleSchema } from '../blocks/nodes/expressible.ts';
import { COMMAND_PROGRESS_FIELD, type CommandArguments } from './command_arguments.ts';
import { RESOURCE_PRUNE_OPTION_FIELDS, type ResourcePruneOptions } from './resource_prune_spec.ts';

/** {@link ResourcePruneOptions} for `@expr/command`, with each option authored as a literal or expression. */
export const expressibleResourcePruneOptionsSchema = ts.exact<
  CommandArguments<ResourcePruneOptions>
>()(
  ts.object(
    {
      dry_run: asExpressibleSchema(
        'ExpressibleResourcePruneDryRun',
        RESOURCE_PRUNE_OPTION_FIELDS.dry_run,
      ),
      ...COMMAND_PROGRESS_FIELD,
    },
    { additionalProperties: false },
  ),
);
