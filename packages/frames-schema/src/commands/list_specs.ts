// TODO: Move list specs whose results do not use frame types into a package that
// does not depend on `@noemata/frames-schema`.
import type { CommandSpec } from '@noemata/commands/command.ts';
import {
  deploymentRevisionSelectorSchema,
  type DeploymentRevisionSelector,
} from '@noemata/cwd/deployment/revision';
import { ts, type Schema } from '@noemata/tinyschema';
import {
  connectorCatalogRowSchema,
  resourceCatalogRowSchema,
  secretCatalogRowSchema,
  workflowCatalogRowSchema,
  type ConnectorCatalogRow,
  type ResourceCatalogRow,
  type SecretCatalogRow,
  type WorkflowCatalogRow,
} from '../catalog/catalog_rows.ts';

/** The rows returned by a list command. */
export interface ListResult<E> {
  /**
   * Rows sorted by `Ref`, with the columns of the matching `@expr/from_*`
   * expression. Rows with listing errors have `Error` set.
   */
  entries: E[];
}

/** Selects the files a list command reads. */
export interface ListOptions {
  /** Workspace path globs, such as `@frames/services/**`. A pattern starting with `!` excludes. */
  paths?: string[];
  /** Encoded frame ID, such as `services/checkout`, whose files are listed. */
  owner?: string;
  /** With `owner`, also lists files hosted by routes below it. */
  subtree?: boolean;
  /**
   * The deployment revision beneath the user's draft. The API server defaults
   * to `latest`. The browser reads the workspace's pinned revision. The CLI
   * reads the checkout and has no flag for this option.
   */
  revision?: DeploymentRevisionSelector;
}

/** The schema of each {@link ListOptions} field. `expressible_list_options.ts` builds the expressible form from the same fields. */
export const LIST_OPTION_FIELDS: {
  [K in keyof ListOptions]-?: Schema<Exclude<ListOptions[K], undefined>>;
} = {
  paths: ts.array(ts.string(), { minItems: 1 }),
  owner: ts.string(),
  subtree: ts.boolean(),
  revision: deploymentRevisionSelectorSchema,
};

const listOptionsSchema = ts.exact<ListOptions>()(
  ts.object(LIST_OPTION_FIELDS, { additionalProperties: false }),
);

const LIST_CLI = {
  listFlags: { '--path': 'paths' },
  valueFlags: { '--owner': 'owner' },
  booleanFlags: { '--subtree': 'subtree' },
} as const;

const LIST_OPTIONS_HELP =
  'Options:\n  --path <glob>    List only files matching the workspace path glob. Repeat to add patterns; prefix with ! to exclude.\n  --owner <route>  List only files hosted by the frame, such as services/checkout.\n  --subtree        With --owner, also list files hosted by routes below it.';

function listResultSchema<E>(entry: Schema<E>) {
  return ts.exact<ListResult<E>>()(ts.robject({ entries: ts.array(entry) }));
}

export const WORKFLOW_LIST_SPEC: CommandSpec<
  readonly ['workflow', 'list'],
  ListOptions,
  ListResult<WorkflowCatalogRow>
> = {
  name: ['workflow', 'list'],
  title: 'List workflows',
  description: 'List the workflows in the workspace.',
  help: () =>
    `Usage: noemata workflow list [options]\n\nLists workflows in \`*.workflows.json\` files, including disabled workflows, with each ref and title. Listing errors are reported, and the command exits with 1 when any occur.\n\n${LIST_OPTIONS_HELP}`,
  options: listOptionsSchema,
  cli: LIST_CLI,
  json: listResultSchema(workflowCatalogRowSchema),
};

export const RESOURCE_LIST_SPEC: CommandSpec<
  readonly ['resource', 'list'],
  ListOptions,
  ListResult<ResourceCatalogRow>,
  never,
  true
> = {
  name: ['resource', 'list'],
  title: 'List resources',
  description: 'List the database resources declared by the workspace.',
  help: () =>
    `Usage: noemata resource list [options]\n\nLists entries in \`*.resources.json\` files, including disabled entries, with each ref, kind, and table. Listing errors are reported, and the command exits with 1 when any occur. Use \`noemata resource status\` to inspect resources installed by the deployment.\n\n${LIST_OPTIONS_HELP}`,
  options: listOptionsSchema,
  cli: LIST_CLI,
  json: listResultSchema(resourceCatalogRowSchema),
  arrow: true,
};

export const CONNECTOR_LIST_SPEC: CommandSpec<
  readonly ['connector', 'list'],
  ListOptions,
  ListResult<ConnectorCatalogRow>
> = {
  name: ['connector', 'list'],
  title: 'List connectors',
  description: 'List the connectors in the workspace.',
  help: () =>
    `Usage: noemata connector list [options]\n\nLists entries in \`*.connectors.json\` files, including disabled entries, with each ref and template. Listing errors are reported, and the command exits with 1 when any occur.\n\n${LIST_OPTIONS_HELP}`,
  options: listOptionsSchema,
  cli: LIST_CLI,
  json: listResultSchema(connectorCatalogRowSchema),
};

export const SECRET_LIST_SPEC: CommandSpec<
  readonly ['secret', 'list'],
  ListOptions,
  ListResult<SecretCatalogRow>
> = {
  name: ['secret', 'list'],
  title: 'List secrets',
  description: 'List the secret declarations in the workspace and the status of their credentials.',
  help: () =>
    `Usage: noemata secret list [options]\n\nLists \`*.secret.json\` declarations with their source, selected revision or environment variable, and whether the host can resolve each value: available, missing, deleted, or unavailable. Environment sources are checked against the environment of the host that runs the command or serves the request. Credential values are never printed. Listing errors are reported, and the command exits with 1 when any occur.\n\n${LIST_OPTIONS_HELP}`,
  options: listOptionsSchema,
  cli: LIST_CLI,
  json: listResultSchema(secretCatalogRowSchema),
};
