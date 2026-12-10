import type { CommandContext } from '@noemata/commands/command.ts';
import type { CommandIO, SelectOption } from '@noemata/commands/command_io.ts';
import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import { escapePointerSegment } from '@noemata/cwd/json';
import type { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import { fileKindOf, schemaFileFor } from '@noemata/frames-store/file_kinds.ts';
import { resolveAuthoredPath } from '@noemata/frames-store/resolve_workspace_path.ts';
import type {
  ConnectorCreateOptions,
  CreateEntryOptions,
  CreateResult,
  ResourceCreateOptions,
  SecretCreateOptions,
  SecretCreateResult,
  WorkflowCreateOptions,
} from '@noemata/frames-schema/commands/create_specs.ts';
import {
  appliesOf,
  ENTRY_KINDS,
  type EntryKind,
} from '@noemata/frames-schema/commands/entry_kinds.ts';
import { NODE_ID_PATTERN } from '@noemata/frames-schema/schema_documents.ts';
import type { SecretDefinition } from '@noemata/frames-schema/secrets/secret_definition.ts';
import { SECRET_ENV_NAME_PATTERN } from '@noemata/frames-schema/secrets/secret_env_name.ts';
import { newSecretRevision } from '@noemata/frames-schema/secrets/secret_revision.ts';
import type { WorkflowSchedule } from '@noemata/frames-schema/workflows/workflow_schedule.ts';
import { effectiveConfigure } from '@noemata/frames-schema/forms/derive_form_configure.ts';
import { textFieldError } from '@noemata/frames-schema/forms/form_field_errors.ts';
import {
  formFieldsOf,
  parameterNameOf,
  type FormField,
} from '@noemata/frames-schema/forms/form_definition.ts';
import type { TemplateUseInput } from '@noemata/frames-schema/templates/use_template_input_schema.ts';
import { requiredParameterNames } from '@noemata/frames-schema/templates/template_parameters.ts';
import type { JSONSchemaObjectType } from '@noemata/tinyschema';
import { templateDescriptionOf } from '../catalog/template_catalog.ts';
import type { TemplateEntry } from '../templates/template_entry.ts';
import {
  checkAuthoredTemplateParameters,
  templateBodyAndParameters,
  type ParameterizedTemplateKind,
} from '../templates/resolve_template_parameters.ts';
import { TemplateParameterError } from '../templates/template_parameter_error.ts';
import { parseTemplateRef } from '../templates/template_ref.ts';
import type { FrameStore } from '../store/frame_store.ts';
import { definesEntry, editInPlace, newFile, readIndexed, writeEdit } from './entry_file_edits.ts';
import { secretPathArgument } from './secret_path_argument.ts';

/** The fields of a command context that a create command reads. */
export type CreateContext<O> = Pick<CommandContext<O>, 'args' | 'io' | 'signal'>;

const PARAMETER_KINDS: Record<EntryKind, ParameterizedTemplateKind> = {
  workflow: 'Workflow',
  resource: 'Resource',
  connector: 'Connector',
};

/** Creates a workflow entry, prompting for a missing title or schedule. */
export function createWorkflow(
  store: FrameStore,
  directory: LayeredWorkingDirectory,
  context: CreateContext<WorkflowCreateOptions>,
): Promise<CreateResult> {
  return createEntry(store, directory, 'workflow', context, async (name) => {
    const { io, args } = context;
    const title =
      args.title ??
      (await io.text({
        message: 'Title of the workflow',
        required: true,
        initialValue: name,
        nonInteractive: { abort: 'Pass --title <text> to title the workflow.' },
      }));
    const schedule =
      args.schedule ??
      ({
        every: await io.duration({
          message: 'Run every',
          initialValue: '5m',
          nonInteractive: {
            abort: `Pass --schedule '{"every": …}' or --schedule false to schedule the workflow.`,
          },
        }),
      } satisfies WorkflowSchedule);
    return { title, schedule };
  });
}

/** Creates a resource entry. */
export function createResource(
  store: FrameStore,
  directory: LayeredWorkingDirectory,
  context: CreateContext<ResourceCreateOptions>,
): Promise<CreateResult> {
  return createEntry(store, directory, 'resource', context, async () => ({}));
}

/** Creates a connector entry. */
export function createConnector(
  store: FrameStore,
  directory: LayeredWorkingDirectory,
  context: CreateContext<ConnectorCreateOptions>,
): Promise<CreateResult> {
  return createEntry(store, directory, 'connector', context, async () => ({}));
}

/**
 * Writes a `*.secret.json` declaration at `context.args.path`. Without `env`
 * the declaration is managed with a generated revision, which `secret set`
 * fills. On a terminal, asks for the source when `env` is omitted. Refuses an
 * existing path and a pack-managed file. Does not publish.
 */
export async function createSecret(
  store: FrameStore,
  directory: LayeredWorkingDirectory,
  { args, io, signal }: CreateContext<SecretCreateOptions>,
): Promise<SecretCreateResult> {
  const path = secretPathArgument(args.path);
  await assertOwnedFile(store, path, 'declaration');
  if (store.getFrameTree().entries.has(path)) {
    throw new CommandFailedError(`"${path}" already exists.`, { statusCode: 409, option: 'path' });
  }
  const env = args.env ?? (await askSecretEnv(io));
  const declaration: SecretDefinition = {
    ...(args.description !== undefined && { description: args.description }),
    source: env === null ? { managed: { revision: newSecretRevision() } } : { env: { name: env } },
  };
  signal.throwIfAborted();
  if (args.dry_run === true) {
    return { path, declaration, written: false };
  }
  await writeEdit(
    directory,
    path,
    { text: `${JSON.stringify(declaration, null, 2)}\n`, condition: { ifAbsent: {} } },
    signal,
  );
  return { path, declaration, written: true };
}

/** Fails when an installed pack manages `path`; `what` names the thing the command creates. */
async function assertOwnedFile(store: FrameStore, path: string, what: string): Promise<void> {
  const pack = await store.packOf(path);
  if (pack !== null) {
    throw new CommandFailedError(
      `"${path}" is managed by the "${pack.integrationId}" pack. Create the ${what} in a file you own.`,
      { option: 'path' },
    );
  }
}

/** Returns the environment variable name, or `null` for a managed declaration. Non-interactive runs choose managed. */
async function askSecretEnv(io: CommandIO): Promise<string | null> {
  const source = await io.select({
    message: 'Where the value lives',
    options: [
      { value: 'managed', label: 'Managed', hint: 'stored with noemata secret set' },
      { value: 'env', label: 'Environment variable' },
    ],
    initialValue: 'managed',
    nonInteractive: { answer: 'managed' },
  });
  if (source === 'managed') {
    return null;
  }
  return io.text({
    message: 'Environment variable (NOEMATA_SECRET_…)',
    required: true,
    validate: (value) =>
      new RegExp(SECRET_ENV_NAME_PATTERN).test(value)
        ? null
        : 'Use a name that starts with NOEMATA_SECRET_.',
    nonInteractive: { abort: 'Pass --env <NAME> to read the value from the environment.' },
  });
}

/**
 * Adds a template-based entry to `context.args.path`, creating the file when
 * needed. Prompts for omitted values on a terminal. `entryFields` supplies
 * fields specific to the entry kind. Fails when the target is pack-managed,
 * has another file kind, or already defines the entry name. Writes only when
 * the file hash matches the hash indexed by the store. Does not publish.
 */
async function createEntry(
  store: FrameStore,
  directory: LayeredWorkingDirectory,
  kind: EntryKind,
  { args, io, signal }: CreateContext<CreateEntryOptions>,
  entryFields: (name: string) => Promise<Record<string, unknown>>,
): Promise<CreateResult> {
  const { key, fileKind, suffix } = ENTRY_KINDS[kind];
  const { path } = args;
  if (fileKindOf(path)?.kind !== fileKind) {
    throw new CommandFailedError(`"${path}" is not a \`*${suffix}\` file.`, { option: 'path' });
  }
  await assertOwnedFile(store, path, kind);
  const template = await findTemplate(store, io, kind, path, args.template, signal);
  const name = args.name ?? (await askName(io, kind));
  const base = await readIndexed(directory, path, store.getFrameTree().entries.get(path), signal);
  if (base !== null && definesEntry(base, key, name)) {
    throw new CommandFailedError(`"${path}" already defines "${name}".`, {
      statusCode: 409,
      option: 'name',
    });
  }
  const { parameters } = templateBodyAndParameters(template.definition);
  const params = await collectParams(io, template, parameters, args.params ?? {});
  checkParams(parameters, params, PARAMETER_KINDS[kind]);
  const fields = await entryFields(name);
  const use: TemplateUseInput =
    Object.keys(params).length === 0 ? template.authoredRef : { ref: template.authoredRef, params };
  const entry = { ...fields, use, enabled: args.enabled ?? true };
  const pointer = `/${key}/${escapePointerSegment(name)}`;
  const applies = appliesOf(kind, path);
  const result = (written: boolean): CreateResult => ({
    path,
    name,
    pointer,
    entry,
    created_file: base === null,
    written,
    applies,
  });
  if (args.dry_run === true) {
    return result(false);
  }
  const edit =
    base === null
      ? newFile({ $schema: schemaPathFor(path), [key]: {} }, [key, name], entry)
      : editInPlace(base, [key, name], entry);
  await writeEdit(directory, path, edit, signal);
  return result(true);
}

/** A template and the reference to write into the entry. */
interface SelectedTemplate extends TemplateEntry {
  authoredRef: string;
}

/**
 * Finds `ref`, or prompts for a template of `kind` when `ref` is undefined.
 * Resolves relative references against the target file's directory.
 */
async function findTemplate(
  store: FrameStore,
  io: CommandIO,
  kind: EntryKind,
  path: string,
  ref: string | undefined,
  signal: AbortSignal,
): Promise<SelectedTemplate> {
  if (ref === undefined) {
    const { entries, errors } = await store.listTemplates({ paths: null, owner: null });
    const byRef = new Map(
      entries.filter((entry) => entry.kind === kind).map((entry) => [entry.ref, entry]),
    );
    const options: SelectOption<string>[] = [...byRef.values()].map((entry) => {
      const { body, parameters } = templateBodyAndParameters(entry.definition);
      return {
        value: entry.ref,
        label: entry.name,
        hint: templateDescriptionOf(entry.kind, body, parameters) ?? entry.path,
      };
    });
    if (options.length === 0) {
      throw new CommandFailedError(
        `The workspace has no ${kind} templates.${listingErrors(errors)}`,
      );
    }
    signal.throwIfAborted();
    const selected = await io.select({
      message: `Template for the ${kind}`,
      options,
      nonInteractive: { abort: `Pass --template <path>#<name> to choose a ${kind} template.` },
    });
    const entry = byRef.get(selected);
    if (entry === undefined) {
      throw new CommandFailedError(`No ${kind} template "${selected}".`);
    }
    return { ...entry, authoredRef: selected };
  }
  let parsed: ReturnType<typeof parseTemplateRef>;
  try {
    parsed = parseTemplateRef(ref, kind);
  } catch (error) {
    if (TemplateParameterError.is(error)) {
      throw new CommandFailedError(error.message, { cause: error });
    }
    throw error;
  }
  const file = resolveAuthoredPath(parsed.fileId, path);
  const { entries, errors } = await store.listTemplates({ paths: [file], owner: null });
  const resolvedRef = `${file}${parsed.ref.slice(parsed.fileId.length)}`;
  const entry = entries.find((candidate) => candidate.ref === resolvedRef);
  if (entry === undefined) {
    throw new CommandFailedError(`No ${kind} template "${ref}".${listingErrors(errors)}`);
  }
  return { ...entry, authoredRef: parsed.ref };
}

function listingErrors(errors: Map<string, Error[]>): string {
  const messages = [...errors.values()].flat().map((error) => error.message);
  return messages.length === 0 ? '' : `\n${messages.join('\n')}`;
}

function askName(io: CommandIO, kind: string): Promise<string> {
  return io.text({
    message: `Name of the ${kind}`,
    required: true,
    validate: (value) =>
      NODE_ID_PATTERN.test(value)
        ? null
        : 'Use a name that starts with a letter or underscore and contains only letters, numbers, underscores, or hyphens.',
    nonInteractive: { abort: `Pass --name <name> to name the ${kind}.` },
  });
}

/**
 * Prompts for omitted template parameters through their `params.<name>`
 * form fields and skips form-local fields. In non-interactive runs, only
 * required fields and required parameters without defaults cause an abort.
 */
async function collectParams(
  io: CommandIO,
  template: TemplateEntry,
  parameters: JSONSchemaObjectType,
  supplied: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const configure = effectiveConfigure(template.definition);
  const required = new Set(requiredParameterNames(parameters));
  const params = { ...supplied };
  for (const field of configure === null ? [] : formFieldsOf(configure)) {
    const name = parameterNameOf(field.key);
    if (name === null || name in params) {
      continue;
    }
    if (io.mode === 'non-interactive' && field.required !== true && !required.has(name)) {
      continue;
    }
    params[name] = await askField(io, field, name);
  }
  return params;
}

/** Asks for the parameter `name` through the prompt of its field's kind. */
async function askField(io: CommandIO, field: FormField, name: string): Promise<unknown> {
  const message = field.title ?? name;
  const abort = `Pass --params '{"${name}": …}' to set the parameter.`;
  const required = field.required === true;
  /** The prompt fields shared by every kind: the literal default, or an abort naming the flag. */
  const prompt = <T>(initialValue: T | undefined) => ({
    message,
    initialValue,
    nonInteractive: answerOr(initialValue, abort),
  });
  if ('text' in field) {
    return io.text({
      ...prompt(literal(field.text.default, 'string')),
      required,
      placeholder: field.text.placeholder,
      validate: (value) => (value === '' ? null : textFieldError(field.text, value)),
    });
  }
  if ('number' in field) {
    return io.number({
      ...prompt(literal(field.number.default, 'number')),
      minimum: field.number.minimum,
      maximum: field.number.maximum,
      integer: field.number.integer,
    });
  }
  if ('date' in field) {
    return io.date(prompt(literal(field.date.default, 'string')));
  }
  if ('duration' in field) {
    return io.duration(prompt(literal(field.duration.default, 'string')));
  }
  if ('confirm' in field) {
    return io.confirm(prompt(literal(field.confirm.default, 'boolean')));
  }
  if ('secret' in field) {
    const path = await io.text({
      message: `${message} (path of a \`*.secret.json\` declaration)`,
      required: true,
      nonInteractive: { abort },
    });
    return { '@expr/secret': path };
  }
  const options = 'select' in field ? field.select.options : field.multiselect.options;
  if (!Array.isArray(options)) {
    throw new CommandFailedError(
      `The options of "${name}" are an expression, which the command cannot evaluate. ${abort}`,
    );
  }
  const offered: SelectOption<string>[] = options.map((option) => {
    const value = literal(option.value, 'string');
    const title = literal(option.title, 'string');
    if (value === undefined || (option.title !== undefined && title === undefined)) {
      throw new CommandFailedError(
        `An option of "${name}" is an expression, which the command cannot evaluate. ${abort}`,
      );
    }
    return { value, label: title ?? value };
  });
  if ('select' in field) {
    return io.select({ ...prompt(literal(field.select.default, 'string')), options: offered });
  }
  const initial = field.multiselect.default;
  const initialValues =
    Array.isArray(initial) && initial.every((value) => typeof value === 'string')
      ? initial
      : undefined;
  return io.multiselect({
    message,
    options: offered,
    initialValues,
    required,
    nonInteractive: answerOr(initialValues, abort),
  });
}

type LiteralType = { string: string; number: number; boolean: boolean };

/** `value` when it is a literal of `type`; `undefined` for an expression or an absent default. */
function literal<T extends keyof LiteralType>(value: unknown, type: T): LiteralType[T] | undefined {
  return typeof value === type ? (value as LiteralType[T]) : undefined;
}

/** The unattended answer: the literal default, or an abort naming the flag. */
function answerOr<T>(value: T | undefined, abort: string): { answer: T } | { abort: string } {
  return value === undefined ? { abort } : { answer: value };
}

/** Rejects undeclared or missing parameters, unbound secrets, and values that fail the parameter schema. */
function checkParams(
  parameters: JSONSchemaObjectType,
  params: Record<string, unknown>,
  kind: ParameterizedTemplateKind,
): void {
  try {
    checkAuthoredTemplateParameters(parameters, params, kind);
  } catch (error) {
    if (TemplateParameterError.is(error)) {
      throw new CommandFailedError(error.message, {
        cause: error,
        option: error.parameter === null ? 'params' : `params.${error.parameter}`,
      });
    }
    throw error;
  }
}

/** Returns the path of the kind's generated schema under `.data/schemas/`, relative to the new file's directory. */
function schemaPathFor(path: string): string {
  const depth = path.split('/').length - 1;
  return `${'../'.repeat(depth)}.data/schemas/${schemaFileFor(path)}`;
}
