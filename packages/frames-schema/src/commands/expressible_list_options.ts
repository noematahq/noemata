import { ts } from '@noemata/tinyschema';
import { asExpressibleSchema } from '../blocks/nodes/expressible.ts';
import { COMMAND_PROGRESS_FIELD, type CommandArguments } from './command_arguments.ts';
import { LIST_OPTION_FIELDS, type ListOptions } from './list_specs.ts';

/** {@link ListOptions} for `@expr/command`, with each option authored as a literal or expression. */
export const expressibleListOptionsSchema = ts.exact<CommandArguments<ListOptions>>()(
  ts.object(
    {
      paths: asExpressibleSchema('ExpressibleListPaths', LIST_OPTION_FIELDS.paths),
      owner: asExpressibleSchema('ExpressibleListOwner', LIST_OPTION_FIELDS.owner),
      subtree: asExpressibleSchema('ExpressibleListSubtree', LIST_OPTION_FIELDS.subtree),
      revision: asExpressibleSchema('ExpressibleListRevision', LIST_OPTION_FIELDS.revision),
      ...COMMAND_PROGRESS_FIELD,
    },
    { additionalProperties: false },
  ),
);
