import type { CommandSpec } from '@noemata/commands/command.ts';
import type { CommandCLIArguments } from '@noemata/commands/command_cli_arguments.ts';
import { ts, type Schema } from '@noemata/tinyschema';
import { NODE_ID_PATTERN } from '../schema_documents.ts';
import { SECRET_ENV_NAME_PATTERN } from '../secrets/secret_env_name.ts';
import { secretDefinitionSchema, type SecretDefinition } from '../secrets/secret_definition.ts';
import { workflowScheduleSchema, type WorkflowSchedule } from '../workflows/workflow_schedule.ts';
import { ENTRY_KINDS, type EntryKind } from './entry_kinds.ts';

/** Options shared by workflow, resource, and connector creation. */
export interface CreateEntryOptions {
  /** Workspace path of the file that receives the entry, such as `@frames/mine/alerts.workflows.json`. Created when absent. */
  path: string;
  /** The entry's key in the file: a letter or underscore, then letters, digits, underscores, or hyphens. An interactive run prompts when omitted. */
  name?: string;
  /** Template reference in `<path>#/<segment>/<name>` or `<path>#<name>` form. An interactive run offers templates of this kind when omitted. */
  template?: string;
  /** Template parameter values. An interactive run prompts for form parameters omitted from `params`. */
  params?: Record<string, unknown>;
  /** The entry's `enabled` field. Defaults to true. */
  enabled?: boolean;
  /** Returns the entry that would be written without changing the file. */
  dry_run?: boolean;
}

export interface WorkflowCreateOptions extends CreateEntryOptions {
  /** The workflow's display title. An interactive run prompts when omitted, with the name as the initial value. */
  title?: string;
  /** The workflow's schedule, or `false` for a workflow without one. An interactive run asks for an interval when omitted. */
  schedule?: WorkflowSchedule | false;
}

export type ResourceCreateOptions = CreateEntryOptions;

export type ConnectorCreateOptions = CreateEntryOptions;

export interface CreateResult {
  /** Workspace path of the file that holds the entry. */
  path: string;
  /** The entry's key in that file. */
  name: string;
  /** JSON pointer of the entry in that file, such as `/workflows/nightly`. */
  pointer: string;
  /** The entry as written, or as it would be written in a dry run. */
  entry: Record<string, unknown>;
  /** Whether the command created the file. */
  created_file: boolean;
  /** `false` in a dry run. */
  written: boolean;
  /** `now` for a workflow or connector in a local file; `on_publish` for other entries. */
  applies: 'now' | 'on_publish';
}

export interface SecretCreateOptions {
  /** Workspace path of the declaration to create, such as `@frames/mine/slack.secret.json`. */
  path: string;
  description?: string;
  /**
   * The environment variable that holds the value, which must start with
   * `NOEMATA_SECRET_`. Without it the declaration is managed: the command
   * generates a revision, and `secret set` stores the value at it.
   */
  env?: string;
  /** Returns the declaration that would be written without changing the file. */
  dry_run?: boolean;
}

export interface SecretCreateResult {
  /** Workspace path of the declaration. */
  path: string;
  /** The declaration as written, or as it would be written in a dry run. */
  declaration: SecretDefinition;
  /** `false` in a dry run. */
  written: boolean;
}

/** The spec of an entry create command, with the kind it writes. */
export interface CreateSpec<K extends EntryKind, O extends CreateEntryOptions> extends CommandSpec<
  readonly [K, 'create'],
  O,
  CreateResult
> {
  kind: K;
}

export type WorkflowCreateSpec = CreateSpec<'workflow', WorkflowCreateOptions>;
export type ResourceCreateSpec = CreateSpec<'resource', ResourceCreateOptions>;
export type ConnectorCreateSpec = CreateSpec<'connector', ConnectorCreateOptions>;
export type SecretCreateSpec = CommandSpec<
  readonly ['secret', 'create'],
  SecretCreateOptions,
  SecretCreateResult
>;

/** A JSON object with arbitrary properties. */
const jsonObjectSchema = ts.raw<Record<string, unknown>>({ type: 'object', properties: {} });

/** Schemas for the fields of {@link CreateEntryOptions}. `expressible_create_options.ts` builds the expressible forms from these. */
export const CREATE_ENTRY_OPTION_FIELDS: {
  [K in keyof CreateEntryOptions]-?: Schema<Exclude<CreateEntryOptions[K], undefined>>;
} = {
  path: ts.string(),
  name: ts.string({ pattern: NODE_ID_PATTERN.source }),
  template: ts.string(),
  params: jsonObjectSchema,
  enabled: ts.boolean(),
  dry_run: ts.boolean(),
};

/** Schemas for the workflow fields of {@link WorkflowCreateOptions}. */
export const WORKFLOW_CREATE_OPTION_FIELDS: {
  [K in Exclude<keyof WorkflowCreateOptions, keyof CreateEntryOptions>]-?: Schema<
    Exclude<WorkflowCreateOptions[K], undefined>
  >;
} = {
  title: ts.string(),
  schedule: ts.oneOf([workflowScheduleSchema, ts.boolean(false)]),
};

/** Schemas for the fields of {@link SecretCreateOptions}. */
export const SECRET_CREATE_OPTION_FIELDS: {
  [K in keyof SecretCreateOptions]-?: Schema<Exclude<SecretCreateOptions[K], undefined>>;
} = {
  path: ts.string(),
  description: ts.string(),
  env: ts.string({ pattern: SECRET_ENV_NAME_PATTERN }),
  dry_run: ts.boolean(),
};

const createEntryOptionsSchema = ts.exact<CreateEntryOptions>()(
  ts.object(CREATE_ENTRY_OPTION_FIELDS, { required: ['path'], additionalProperties: false }),
);

const workflowCreateOptionsSchema = ts.exact<WorkflowCreateOptions>()(
  ts.object(
    { ...CREATE_ENTRY_OPTION_FIELDS, ...WORKFLOW_CREATE_OPTION_FIELDS },
    { required: ['path'], additionalProperties: false },
  ),
);

const secretCreateOptionsSchema = ts.exact<SecretCreateOptions>()(
  ts.object(SECRET_CREATE_OPTION_FIELDS, { required: ['path'], additionalProperties: false }),
);

const createResultSchema = ts.exact<CreateResult>()(
  ts.robject({
    path: ts.string(),
    name: ts.string(),
    pointer: ts.string(),
    entry: jsonObjectSchema,
    created_file: ts.boolean(),
    written: ts.boolean(),
    applies: ts.string({ enum: ts.enum('now', 'on_publish') }),
  }),
);

const secretCreateResultSchema = ts.exact<SecretCreateResult>()(
  ts.robject({ path: ts.string(), declaration: secretDefinitionSchema, written: ts.boolean() }),
);

const CREATE_ENTRY_CLI = {
  positionals: ['path'],
  valueFlags: { '--name': 'name', '--template': 'template' },
  jsonFlags: { '--params': 'params' },
  booleanFlags: { '--dry-run': 'dry_run' },
  negatedFlags: { '--disabled': 'enabled' },
} as const satisfies CommandCLIArguments<keyof CreateEntryOptions>;

const WORKFLOW_CREATE_CLI = {
  ...CREATE_ENTRY_CLI,
  valueFlags: { ...CREATE_ENTRY_CLI.valueFlags, '--title': 'title' },
  jsonFlags: { ...CREATE_ENTRY_CLI.jsonFlags, '--schedule': 'schedule' },
} as const satisfies CommandCLIArguments<keyof WorkflowCreateOptions>;

const CREATE_ENTRY_OPTIONS_HELP =
  "  --name <name>        The entry's key in the file.\n  --template <ref>     The template, as <path>#<name>.\n  --params <json>      Values for the template's parameters, as a JSON object.\n  --disabled           Write the entry with `enabled: false`.\n  --dry-run            Print the entry without writing it.";

const WORKFLOW_CREATE_OPTIONS_HELP =
  '  --title <text>       The workflow\'s title.\n  --schedule <json>    The schedule, such as \'{"every": "5m"}\', or false for a workflow without one.';

function createEntrySpec<K extends EntryKind, O extends CreateEntryOptions>(
  kind: K,
  options: Schema<O>,
  cli: CommandCLIArguments<Extract<keyof O, string>>,
  optionsHelp: string,
): CreateSpec<K, O> {
  const { suffix, publishes } = ENTRY_KINDS[kind];
  const effect = publishes
    ? 'The entry takes effect on publish.'
    : 'The entry takes effect on publish, or at once in a local file.';
  return {
    name: [kind, 'create'],
    kind,
    title: `Create a ${kind}`,
    description: `Add a ${kind} that uses a template to a \`*${suffix}\` file.`,
    help: () =>
      `Usage: noemata ${kind} create <path> [options]\n\nAdds a template-based ${kind} entry to the \`*${suffix}\` file at the workspace path. Creates the file when absent. Refuses pack-managed files and names already defined in the file. ${effect} Does not publish.\n\nOptions:\n${optionsHelp}\n\nOn a terminal, the command asks for the values that the flags omit.`,
    options,
    cli,
    json: createResultSchema,
  };
}

export const WORKFLOW_CREATE_SPEC: WorkflowCreateSpec = createEntrySpec(
  'workflow',
  workflowCreateOptionsSchema,
  WORKFLOW_CREATE_CLI,
  `${CREATE_ENTRY_OPTIONS_HELP}\n${WORKFLOW_CREATE_OPTIONS_HELP}`,
);

export const RESOURCE_CREATE_SPEC: ResourceCreateSpec = createEntrySpec(
  'resource',
  createEntryOptionsSchema,
  CREATE_ENTRY_CLI,
  CREATE_ENTRY_OPTIONS_HELP,
);

export const CONNECTOR_CREATE_SPEC: ConnectorCreateSpec = createEntrySpec(
  'connector',
  createEntryOptionsSchema,
  CREATE_ENTRY_CLI,
  CREATE_ENTRY_OPTIONS_HELP,
);

export const SECRET_CREATE_SPEC: SecretCreateSpec = {
  name: ['secret', 'create'],
  title: 'Create a secret declaration',
  description: 'Write a `*.secret.json` declaration for a managed or environment credential.',
  help: () =>
    'Usage: noemata secret create <path> [options]\n\nWrites a `*.secret.json` declaration at the workspace path. Without `--env` the declaration is managed with a generated revision, and `noemata secret set <path>` stores the value. Refuses an existing path and a pack-managed file. Does not store a value and does not publish.\n\nOptions:\n  --env <NAME>           Read the value from the environment variable, which must start with NOEMATA_SECRET_.\n  --description <text>   Describe the credential.\n  --dry-run              Print the declaration without writing it.\n\nOn a terminal, the command asks for the source when --env is omitted.',
  options: secretCreateOptionsSchema,
  cli: {
    positionals: ['path'],
    valueFlags: { '--env': 'env', '--description': 'description' },
    booleanFlags: { '--dry-run': 'dry_run' },
  },
  json: secretCreateResultSchema,
};
