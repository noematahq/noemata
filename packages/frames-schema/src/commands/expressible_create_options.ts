import { ts, type Schema } from '@noemata/tinyschema';
import { asExpressibleSchema } from '../blocks/nodes/expressible.ts';
import { COMMAND_PROGRESS_FIELD, type CommandArguments } from './command_arguments.ts';
import {
  CREATE_ENTRY_OPTION_FIELDS,
  SECRET_CREATE_OPTION_FIELDS,
  WORKFLOW_CREATE_OPTION_FIELDS,
  type CreateEntryOptions,
  type SecretCreateOptions,
  type WorkflowCreateOptions,
} from './create_specs.ts';

const entryFields = {
  path: asExpressibleSchema('ExpressibleCreatePath', CREATE_ENTRY_OPTION_FIELDS.path),
  name: asExpressibleSchema('ExpressibleCreateName', CREATE_ENTRY_OPTION_FIELDS.name),
  template: asExpressibleSchema('ExpressibleCreateTemplate', CREATE_ENTRY_OPTION_FIELDS.template),
  params: asExpressibleSchema('ExpressibleCreateParams', CREATE_ENTRY_OPTION_FIELDS.params),
  enabled: asExpressibleSchema('ExpressibleCreateEnabled', CREATE_ENTRY_OPTION_FIELDS.enabled),
  dry_run: asExpressibleSchema('ExpressibleCreateDryRun', CREATE_ENTRY_OPTION_FIELDS.dry_run),
  ...COMMAND_PROGRESS_FIELD,
};

/** {@link CreateEntryOptions} for `@expr/command`, with each option authored as a literal or expression. */
export const expressibleCreateEntryOptionsSchema: Schema<CommandArguments<CreateEntryOptions>> =
  ts.exact<CommandArguments<CreateEntryOptions>>()(
    ts.object(entryFields, { required: ['path'], additionalProperties: false }),
  );

/** {@link WorkflowCreateOptions} as `@expr/command` authors them. */
export const expressibleWorkflowCreateOptionsSchema: Schema<
  CommandArguments<WorkflowCreateOptions>
> = ts.exact<CommandArguments<WorkflowCreateOptions>>()(
  ts.object(
    {
      ...entryFields,
      title: asExpressibleSchema(
        'ExpressibleWorkflowCreateTitle',
        WORKFLOW_CREATE_OPTION_FIELDS.title,
      ),
      schedule: asExpressibleSchema(
        'ExpressibleWorkflowCreateSchedule',
        WORKFLOW_CREATE_OPTION_FIELDS.schedule,
      ),
    },
    { required: ['path'], additionalProperties: false },
  ),
);

/** {@link SecretCreateOptions} as `@expr/command` authors them. */
export const expressibleSecretCreateOptionsSchema: Schema<CommandArguments<SecretCreateOptions>> =
  ts.exact<CommandArguments<SecretCreateOptions>>()(
    ts.object(
      {
        path: asExpressibleSchema('ExpressibleSecretCreatePath', SECRET_CREATE_OPTION_FIELDS.path),
        description: asExpressibleSchema(
          'ExpressibleSecretCreateDescription',
          SECRET_CREATE_OPTION_FIELDS.description,
        ),
        env: asExpressibleSchema('ExpressibleSecretCreateEnv', SECRET_CREATE_OPTION_FIELDS.env),
        dry_run: asExpressibleSchema(
          'ExpressibleSecretCreateDryRun',
          SECRET_CREATE_OPTION_FIELDS.dry_run,
        ),
        ...COMMAND_PROGRESS_FIELD,
      },
      { required: ['path'], additionalProperties: false },
    ),
  );
