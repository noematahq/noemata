import { ts, type Schema } from '@noemata/tinyschema';
import { asExpressibleSchema } from '../blocks/nodes/expressible.ts';
import { COMMAND_PROGRESS_FIELD, type CommandArguments } from './command_arguments.ts';
import { SECRET_SET_OPTION_FIELDS, type SecretSetOptions } from './secret_set_spec.ts';

/** {@link SecretSetOptions} for `@expr/command`, with each option authored as a literal or expression. */
export const expressibleSecretSetOptionsSchema: Schema<CommandArguments<SecretSetOptions>> =
  ts.exact<CommandArguments<SecretSetOptions>>()(
    ts.object(
      {
        path: asExpressibleSchema('ExpressibleSecretSetPath', SECRET_SET_OPTION_FIELDS.path),
        value: asExpressibleSchema('ExpressibleSecretSetValue', SECRET_SET_OPTION_FIELDS.value),
        ...COMMAND_PROGRESS_FIELD,
      },
      { required: ['path', 'value'], additionalProperties: false },
    ),
  );
