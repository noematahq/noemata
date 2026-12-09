import type { CommandSpec } from '@noemata/commands/command.ts';
import { ts, type Schema } from '@noemata/tinyschema';

export interface SecretSetOptions {
  /** Workspace path of the declaration, such as `@frames/mine/slack.secret.json`. */
  path: string;
  /** The credential value; the command does not log, print, or return it. */
  value: string;
}

export interface SecretSetResult {
  /** Workspace path of the declaration. */
  path: string;
  /** `managed` for a credential store, `env` for an environment variable. */
  source: 'managed' | 'env';
  /** The managed revision that holds the value, or `null` for an environment source. */
  revision: string | null;
  /** The environment variable that holds the value, or `null` for a managed source. */
  env: string | null;
  /** Whether the command rewrote the declaration to select a new revision. */
  written: boolean;
}

export type SecretSetSpec = CommandSpec<
  readonly ['secret', 'set'],
  SecretSetOptions,
  SecretSetResult
>;

/** Schemas for the fields of {@link SecretSetOptions}. */
export const SECRET_SET_OPTION_FIELDS: {
  [K in keyof SecretSetOptions]-?: Schema<Exclude<SecretSetOptions[K], undefined>>;
} = { path: ts.string(), value: ts.string({ minLength: 1 }) };

const secretSetOptionsSchema = ts.exact<SecretSetOptions>()(
  ts.object(SECRET_SET_OPTION_FIELDS, { required: ['path', 'value'], additionalProperties: false }),
);

const secretSetResultSchema = ts.exact<SecretSetResult>()(
  ts.robject({
    path: ts.string(),
    source: ts.string({ enum: ts.enum('managed', 'env') }),
    revision: ts.oneOf([ts.string(), ts.null()]),
    env: ts.oneOf([ts.string(), ts.null()]),
    written: ts.boolean(),
  }),
);

/**
 * Stores a credential value for a declaration. The API server and browser
 * register this command. The separate CLI command, `noemata secret set`,
 * reads values from a prompt, stdin, or a file.
 */
export const SECRET_SET_SPEC: SecretSetSpec = {
  name: ['secret', 'set'],
  title: 'Store a secret value',
  description: 'Store the value for a secret declaration.',
  help: () =>
    "Stores `value` for the declaration at `path`. For a managed declaration, the command uses the selected revision when no credential record exists. Otherwise, it stores the value at a generated revision and updates the declaration. For an environment declaration, it stores the value in the host's secret environment. Values can be up to 64 KiB and are never returned.",
  options: secretSetOptionsSchema,
  json: secretSetResultSchema,
};
