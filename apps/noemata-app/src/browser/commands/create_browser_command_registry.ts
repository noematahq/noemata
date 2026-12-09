import type {
  CommandContext,
  CommandImplementation,
  JSONCommandSpec,
} from '@noemata/commands/command.ts';
import type { CommandName } from '@noemata/commands/command_name.ts';
import { CommandRegistry } from '@noemata/commands/command_registry.ts';
import {
  CONNECTOR_DISABLE_SPEC,
  CONNECTOR_ENABLE_SPEC,
  RESOURCE_DISABLE_SPEC,
  RESOURCE_ENABLE_SPEC,
  WORKFLOW_DISABLE_SPEC,
  WORKFLOW_ENABLE_SPEC,
  type AnyEnabledSpec,
  type EnabledOptions,
  type EnabledResult,
} from '@noemata/frames-schema/commands/enabled_specs.ts';
import {
  CONNECTOR_CREATE_SPEC,
  RESOURCE_CREATE_SPEC,
  SECRET_CREATE_SPEC,
  WORKFLOW_CREATE_SPEC,
} from '@noemata/frames-schema/commands/create_specs.ts';
import {
  createConnectorCommand,
  createResourceCommand,
  createSecretCommand,
  createWorkflowCommand,
} from '@noemata/frames/shared/commands/create_command.ts';
import type { ListContext } from '@noemata/frames/shared/commands/list_commands.ts';
import {
  CONNECTOR_LIST_SPEC,
  RESOURCE_LIST_SPEC,
  SECRET_LIST_SPEC,
  WORKFLOW_LIST_SPEC,
  type ListOptions,
} from '@noemata/frames-schema/commands/list_specs.ts';
import type { DeploymentRevisionSelector } from '@noemata/cwd/deployment/revision';
import {
  RESOURCE_ANALYZE_SPEC,
  type ResourceAnalyzeOptions,
} from '@noemata/frames-schema/commands/resource_analyze_spec.ts';
import { SECRET_SET_SPEC } from '@noemata/frames-schema/commands/secret_set_spec.ts';
import { createSecretSetCommand } from '@noemata/frames/shared/commands/secret_set_command_factory.ts';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import type { FrameWorkspace } from '@noemata/frames/shared/store/open_layered_frame_store.ts';
import type { APIClient } from '@noemata/specs/api/api_client.ts';
import {
  PREVIEW_PUBLICATION_SPEC,
  PUBLISH_SPEC,
  STATUS_SPEC,
} from '@noemata/specs/commands/publication.ts';
import type { PublicationAPI } from './publication_api.ts';
import { createServerCommand } from './server_command.ts';

/** The workspace's frame store and pinned revision supplied as `context.host` to browser commands. */
export interface BrowserCommandHost {
  /** The workspace's frame store, which layers the user's draft over the pinned revision. */
  frameStore: FrameStore;
  /**
   * The workspace's pinned revision. A list command runs on the frame store
   * unless its `revision` names a different revision.
   */
  revision(): DeploymentRevisionSelector;
  /**
   * The workspace's frame store with the working directory it reads, for a
   * command that writes files. Fails with a `409` `CommandFailedError` when the
   * workspace is pinned to a revision that is no longer the deployment head.
   */
  workspace(signal: AbortSignal): Promise<FrameWorkspace>;
  /** The workspace's credential client, for commands that store or check credential values. */
  credentials: CredentialClient;
}

const listCommands = () => import('@noemata/frames/shared/commands/list_commands.ts');

const enabledCommands = () => import('@noemata/frames/shared/commands/enabled_commands.ts');

/**
 * Commands available to browser callers. List commands read the workspace's
 * frame store, and the create, enable, and disable commands write to its
 * working directory. A list, enable, or disable command whose `revision`
 * differs from the pinned revision runs on the API server, which reads the
 * user's draft over that revision; create commands run on the pinned revision.
 * `resource analyze` runs on the API server over the user's draft at its
 * `revision`, or at the pinned revision without one.
 */
export function createBrowserCommandRegistry(client: APIClient, publication: PublicationAPI) {
  const publicationCommands = () => import('./publication_command.ts');
  /** Runs `local` on the workspace when `context` selects the pinned revision, and `server` otherwise. */
  const atRevision = <T>(
    context: CommandContext<ListOptions, never, BrowserCommandHost>,
    local: (store: FrameStore, context: ListContext) => Promise<T>,
    server: (context: CommandContext<ListOptions, never, BrowserCommandHost>) => Promise<T>,
  ): Promise<T> =>
    atPinnedRevision(context) ? local(context.host.frameStore, context) : server(context);
  const list = <R>(
    spec: JSONCommandSpec<CommandName, ListOptions, R>,
    local: (store: FrameStore, context: ListContext) => Promise<R>,
  ): CommandImplementation<ListOptions, { json: R }, never, BrowserCommandHost> => {
    const server = createServerCommand(client, spec);
    return { json: (context) => atRevision(context, local, server.json) };
  };
  const enabled = async (
    spec: AnyEnabledSpec,
  ): Promise<
    CommandImplementation<EnabledOptions, { json: EnabledResult }, never, BrowserCommandHost>
  > => {
    const { setEnabled } = await enabledCommands();
    const server = createServerCommand(client, spec);
    return {
      json: async (context) => {
        if (!atPinnedRevision(context)) {
          return server.json(context);
        }
        const { store, directory } = await context.host.workspace(context.signal);
        return setEnabled(store, directory, spec, context);
      },
    };
  };
  /** The workspace of a create command, which runs on the pinned revision. */
  const workspace = (context: { host: BrowserCommandHost; signal: AbortSignal }) =>
    context.host.workspace(context.signal);
  return new CommandRegistry<{}, BrowserCommandHost>()
    .registerCommand(PUBLISH_SPEC, async () =>
      (await publicationCommands()).createPublishCommand(publication),
    )
    .registerCommand(PREVIEW_PUBLICATION_SPEC, async () =>
      (await publicationCommands()).createPreviewCommand(publication),
    )
    .registerCommand(STATUS_SPEC, async () =>
      (await publicationCommands()).createStatusCommand(publication),
    )
    .registerCommand(WORKFLOW_LIST_SPEC, async () =>
      list(WORKFLOW_LIST_SPEC, (await listCommands()).listWorkflows),
    )
    .registerCommand(RESOURCE_LIST_SPEC, async () => {
      const { listResources, listResourcesTable } = await listCommands();
      const server = createServerCommand(client, RESOURCE_LIST_SPEC);
      return {
        json: (context) => atRevision(context, listResources, server.json),
        arrow: (context) => atRevision(context, listResourcesTable, server.arrow),
      };
    })
    .registerCommand(CONNECTOR_LIST_SPEC, async () =>
      list(CONNECTOR_LIST_SPEC, (await listCommands()).listConnectors),
    )
    .registerCommand(SECRET_LIST_SPEC, async () =>
      list(
        SECRET_LIST_SPEC,
        (await import('@noemata/frames/shared/commands/secret_list_command.ts')).listSecrets,
      ),
    )
    .registerCommand(RESOURCE_ANALYZE_SPEC, async () => {
      const server = createServerCommand(client, RESOURCE_ANALYZE_SPEC);
      /** Returns `context` with the pinned revision when its arguments omit one. */
      const atRevision = (
        context: CommandContext<ResourceAnalyzeOptions, never, BrowserCommandHost>,
      ) => ({
        ...context,
        args: { ...context.args, revision: context.args.revision ?? context.host.revision() },
      });
      return {
        json: (context) => server.json(atRevision(context)),
        arrow: (context) => server.arrow(atRevision(context)),
      };
    })
    .registerCommand(WORKFLOW_ENABLE_SPEC, () => enabled(WORKFLOW_ENABLE_SPEC))
    .registerCommand(WORKFLOW_DISABLE_SPEC, () => enabled(WORKFLOW_DISABLE_SPEC))
    .registerCommand(RESOURCE_ENABLE_SPEC, () => enabled(RESOURCE_ENABLE_SPEC))
    .registerCommand(RESOURCE_DISABLE_SPEC, () => enabled(RESOURCE_DISABLE_SPEC))
    .registerCommand(CONNECTOR_ENABLE_SPEC, () => enabled(CONNECTOR_ENABLE_SPEC))
    .registerCommand(CONNECTOR_DISABLE_SPEC, () => enabled(CONNECTOR_DISABLE_SPEC))
    .registerCommand(WORKFLOW_CREATE_SPEC, createWorkflowCommand(workspace))
    .registerCommand(RESOURCE_CREATE_SPEC, createResourceCommand(workspace))
    .registerCommand(CONNECTOR_CREATE_SPEC, createConnectorCommand(workspace))
    .registerCommand(SECRET_CREATE_SPEC, createSecretCommand(workspace))
    .registerCommand(SECRET_SET_SPEC, createSecretSetCommand(workspace));
}

/** Whether `context` selects the pinned revision or leaves `revision` unset. */
function atPinnedRevision(context: {
  args: { revision?: DeploymentRevisionSelector };
  host: BrowserCommandHost;
}): boolean {
  const { revision } = context.args;
  return revision === undefined || isSameRevision(revision, context.host.revision());
}

function isSameRevision(a: DeploymentRevisionSelector, b: DeploymentRevisionSelector): boolean {
  return a === 'latest' || b === 'latest' ? a === b : a.pinned.id === b.pinned.id;
}

export type BrowserCommandRegistry = ReturnType<typeof createBrowserCommandRegistry>;
