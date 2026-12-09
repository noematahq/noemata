import type { CommandSpec } from '@noemata/commands/command.ts';
import {
  deploymentRevisionSelectorSchema,
  type DeploymentRevisionSelector,
} from '@noemata/cwd/deployment/revision';
import { ts, type Schema } from '@noemata/tinyschema';
import { ENTRY_KINDS, type EntryKind } from './entry_kinds.ts';

export interface EnabledOptions {
  /** The entry, as `<workspace path>#<name>`. */
  ref: string;
  /**
   * The deployment revision beneath the user's draft. The API server defaults
   * to `latest`. The browser runs the command on its pinned revision. The CLI
   * reads the checkout and has no flag for this option.
   */
  revision?: DeploymentRevisionSelector;
}

export interface EnabledResult {
  /** Workspace path of the file that holds the entry's `enabled` field. */
  path: string;
  /** JSON pointer of the `enabled` field in that file, such as `/workflows/nightly/enabled`. */
  pointer: string;
  /** `false` when the entry already had the requested state and no file was written. */
  changed: boolean;
  /** `now` for a workflow or connector in a local file; `on_publish` for every other file and every resource. */
  applies: 'now' | 'on_publish';
}

/** The spec of an enable or disable command, with the kind it changes and the value it sets. */
export interface EnabledSpec<
  K extends EntryKind,
  A extends 'enable' | 'disable',
> extends CommandSpec<readonly [K, A], EnabledOptions, EnabledResult> {
  kind: K;
  enabled: boolean;
}

/** An enable or disable spec of any kind. */
export type AnyEnabledSpec = EnabledSpec<EntryKind, 'enable' | 'disable'>;

/** The schema of each {@link EnabledOptions} field. `expressible_enabled_options.ts` builds the expressible form from the same fields. */
export const ENABLED_OPTION_FIELDS: {
  [K in keyof EnabledOptions]-?: Schema<Exclude<EnabledOptions[K], undefined>>;
} = { ref: ts.string(), revision: deploymentRevisionSelectorSchema };

const enabledOptionsSchema = ts.exact<EnabledOptions>()(
  ts.object(ENABLED_OPTION_FIELDS, { required: ['ref'], additionalProperties: false }),
);

const enabledResultSchema = ts.exact<EnabledResult>()(
  ts.robject({
    path: ts.string(),
    pointer: ts.string(),
    changed: ts.boolean(),
    applies: ts.string({ enum: ts.enum('now', 'on_publish') }),
  }),
);

function enabledSpec<K extends EntryKind, A extends 'enable' | 'disable'>(
  kind: K,
  action: A,
): EnabledSpec<K, A> {
  const enabled = action === 'enable';
  const { files, publishes } = ENTRY_KINDS[kind];
  const effect = publishes
    ? 'The change applies on publish.'
    : 'The change applies on publish, or at once for an entry in a local file.';
  return {
    name: [kind, action],
    kind,
    enabled,
    title: `${enabled ? 'Enable' : 'Disable'} a ${kind}`,
    description: `Set \`enabled\` to ${enabled} for a ${kind}.`,
    help: () =>
      `Usage: noemata ${kind} ${action} <path>#<name>\n\nSets \`enabled\` to ${enabled} for the ${kind} named by the ref, in its ${files}. When an installed pack manages the file, the command writes the entry to the file's \`.overrides.json\` instead. ${effect} The command does not publish.`,
    options: enabledOptionsSchema,
    cli: { positionals: ['ref'] },
    json: enabledResultSchema,
  };
}

export const WORKFLOW_ENABLE_SPEC = enabledSpec('workflow', 'enable');
export const WORKFLOW_DISABLE_SPEC = enabledSpec('workflow', 'disable');
export const RESOURCE_ENABLE_SPEC = enabledSpec('resource', 'enable');
export const RESOURCE_DISABLE_SPEC = enabledSpec('resource', 'disable');
export const CONNECTOR_ENABLE_SPEC = enabledSpec('connector', 'enable');
export const CONNECTOR_DISABLE_SPEC = enabledSpec('connector', 'disable');
