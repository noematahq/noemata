import { ts } from '@noemata/tinyschema';
import { asExpressibleSchema } from '../blocks/nodes/expressible.ts';
import { COMMAND_PROGRESS_FIELD, type CommandArguments } from './command_arguments.ts';
import { ENABLED_OPTION_FIELDS, type EnabledOptions } from './enabled_specs.ts';

/** {@link EnabledOptions} for `@expr/command`, with each option authored as a literal or expression. */
export const expressibleEnabledOptionsSchema = ts.exact<CommandArguments<EnabledOptions>>()(
  ts.object(
    {
      ref: asExpressibleSchema('ExpressibleEnabledRef', ENABLED_OPTION_FIELDS.ref),
      revision: asExpressibleSchema('ExpressibleEnabledRevision', ENABLED_OPTION_FIELDS.revision),
      ...COMMAND_PROGRESS_FIELD,
    },
    { required: ['ref'], additionalProperties: false },
  ),
);
