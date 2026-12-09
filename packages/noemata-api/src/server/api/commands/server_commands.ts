import type { CommandContext } from '@noemata/commands/command.ts';
import { CommandRegistry } from '@noemata/commands/command_registry.ts';
import type { DeploymentHistory } from '@noemata/cwd/deployment/history';
import { MemoryLayer } from '@noemata/cwd/file_layer/memory';
import { readOnly } from '@noemata/cwd/file_layer/read_only';
import { withHash } from '@noemata/cwd/file_system';
import type {
  AnalysisOverlay,
  ResourceAnalyzeHost,
} from '@noemata/frames/shared/commands/resource_analyze_command.ts';
import type { OwnedDBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import type { PlanDemandDriver } from '@noemata/frames/shared/db/resources/plan_demand_analysis.ts';
import {
  RESOURCE_ANALYZE_SPEC,
  type ResourceAnalyzeOptions,
} from '@noemata/frames-schema/commands/resource_analyze_spec.ts';
import type { CatalogPlanner } from '@noemata/frames/shared/catalog/catalog_planner.ts';
import type { DeploymentRevisionSelector } from '@noemata/cwd/deployment/revision';
import type { FileLayer } from '@noemata/cwd/file_layer';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import { enabledCommand } from '@noemata/frames/shared/commands/enabled_command.ts';
import {
  CONNECTOR_DISABLE_SPEC,
  CONNECTOR_ENABLE_SPEC,
  RESOURCE_DISABLE_SPEC,
  RESOURCE_ENABLE_SPEC,
  WORKFLOW_DISABLE_SPEC,
  WORKFLOW_ENABLE_SPEC,
  type AnyEnabledSpec,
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
import { SECRET_SET_SPEC } from '@noemata/frames-schema/commands/secret_set_spec.ts';
import { createSecretSetCommand } from '@noemata/frames/shared/commands/secret_set_command_factory.ts';
import {
  CONNECTOR_LIST_SPEC,
  RESOURCE_LIST_SPEC,
  SECRET_LIST_SPEC,
  WORKFLOW_LIST_SPEC,
  type ListOptions,
} from '@noemata/frames-schema/commands/list_specs.ts';
import { assertPinnedAtHead } from '@noemata/frames/shared/commands/pinned_head.ts';
import type { FrameStore, FrameStoreOptions } from '@noemata/frames/shared/store/frame_store.ts';
import {
  openFrameWorkspace,
  type FrameWorkspace,
} from '@noemata/frames/shared/store/open_layered_frame_store.ts';

/** The dependencies that a server command receives as `context.host`. */
export interface ServerCommandHost {
  /**
   * Opens the requesting user's draft over the deployment files at
   * `revision`. The route disposes the store when the run ends.
   */
  frameStore(revision: DeploymentRevisionSelector): Promise<FrameStore>;
  /**
   * Opens the requesting user's draft over the deployment files at
   * `revision` for a command that writes files: the store and the working
   * directory it reads. Fails with a `409` `CommandFailedError` when
   * `revision` is pinned and the deployment head is another revision. The
   * route disposes the store when the run ends.
   */
  workspace(revision: DeploymentRevisionSelector): Promise<FrameWorkspace>;
  /** The requesting user's credential client, for commands that store or check credential values. */
  credentials: CredentialClient;
  /**
   * Opens the requesting user's draft over the deployment files at
   * `revision`, with `overlay.injected` applied after the overrides files and
   * `overlay.files` added over the draft. The route disposes the store when
   * the run ends.
   */
  openStore(revision: DeploymentRevisionSelector, overlay: AnalysisOverlay): Promise<FrameStore>;
  /** The driver that compiles statements for the server's deployment without a connection. */
  driver(): Promise<PlanDemandDriver>;
  /**
   * Opens an engine that queries the server's database as the requesting
   * user and reads the resource ledger of the deployment at `revision`. The
   * route disposes the engine when the run ends.
   */
  engine(revision: DeploymentRevisionSelector): Promise<OwnedDBEngine>;
}

/** The requesting user's layers at a revision, as {@link createServerCommandHost} opens them. */
export interface ServerCommandLayers {
  layers: readonly FileLayer[];
  /** Deployment history used to compare a pinned revision before a write. */
  history: DeploymentHistory;
  /** Planner used by stores to read workflow changes. */
  planner: CatalogPlanner;
  /** The SQL dialect used to prepare views in the server's database. */
  dialect: FrameStoreOptions['dialect'];
  /** Layers used to read the deployment's resource ledger. */
  areaLayers: readonly FileLayer[];
}

/**
 * Returns the host of one command run. `layersFor` opens the requesting
 * user's layers at a revision. `openEngine` creates an engine that queries
 * as the requesting user and reads the resource ledger through the supplied
 * deployment layers. The route disposes stores and engines when the run ends.
 */
export function createServerCommandHost(options: {
  layersFor: (revision: DeploymentRevisionSelector) => Promise<ServerCommandLayers>;
  openEngine: (areaLayers: readonly FileLayer[]) => Promise<OwnedDBEngine>;
  driver: () => Promise<PlanDemandDriver>;
  store: Omit<FrameStoreOptions, 'planner' | 'dialect'>;
  credentials: CredentialClient;
  resources: AsyncDisposableStack;
  signal: AbortSignal;
}): ServerCommandHost {
  const {
    layersFor,
    openEngine,
    driver,
    store: storeOptions,
    credentials,
    resources,
    signal,
  } = options;
  const open = async (
    { layers, planner, dialect }: ServerCommandLayers,
    overlays: Pick<FrameStoreOptions, 'overlays'>,
  ) => {
    const workspace = await openFrameWorkspace(
      layers,
      { ...storeOptions, ...overlays, dialect, planner },
      null,
      signal,
    );
    resources.adopt(workspace.store, (store) => store.dispose());
    return workspace;
  };
  return {
    credentials,
    frameStore: async (revision) => (await open(await layersFor(revision), {})).store,
    workspace: async (revision) => {
      const opened = await layersFor(revision);
      await assertPinnedAtHead(revision, () => opened.history.headID(signal));
      return open(opened, {});
    },
    openStore: async (revision, { injected, files }) => {
      const opened = await layersFor(revision);
      const layers =
        files.length === 0
          ? opened.layers
          : [
              readOnly(
                new MemoryLayer({
                  id: 'analysis',
                  files: files.map(({ path, text }) =>
                    withHash({ path, contents: { string: text } }),
                  ),
                }),
              ),
              ...opened.layers,
            ];
      return (await open({ ...opened, layers }, { overlays: { injected } })).store;
    },
    driver,
    engine: async (revision) =>
      resources.use(await openEngine((await layersFor(revision)).areaLayers)),
  };
}

/**
 * Creates the `resource analyze` host for the revision in the arguments, or
 * `latest` when no revision is supplied. The host caches the base frame store
 * for the run. Its `inputs` method reads demand records and executions through
 * that store's views using an engine that queries as the requesting user.
 */
function analysisHost(
  context: CommandContext<ResourceAnalyzeOptions, never, ServerCommandHost>,
): ResourceAnalyzeHost {
  const { host } = context;
  const revision = context.args.revision ?? 'latest';
  let base: Promise<FrameStore> | null = null;
  const frameStore = () => (base ??= host.frameStore(revision));
  return {
    frameStore,
    openStore: (overlay) => host.openStore(revision, overlay),
    driver: () => host.driver(),
    inputs: async (windowMs, signal) => {
      const [{ engineQueryRunner, fetchAnalyzeInputs }, store, engine] = await Promise.all([
        import('@noemata/frames/shared/commands/resource_analyze_inputs.ts'),
        frameStore(),
        host.engine(revision),
      ]);
      return fetchAnalyzeInputs(engineQueryRunner(engine, store), windowMs, Date.now(), signal);
    },
  };
}

const listCommands = () => import('@noemata/frames/shared/commands/list_commands.ts');

/** Opens the store at the revision that a list command's arguments select. */
function listStore(context: { args: ListOptions; host: ServerCommandHost }): Promise<FrameStore> {
  return context.host.frameStore(context.args.revision ?? 'latest');
}

/** Creates the command of `spec`, using the draft at the revision selected by its arguments. */
const enabled = (spec: AnyEnabledSpec) =>
  enabledCommand<ServerCommandHost>(spec, (context) =>
    context.host.workspace(context.args.revision ?? 'latest'),
  );

/** Opens the user's draft over the latest revision for a create command. */
const latestWorkspace = (context: { host: ServerCommandHost }) => context.host.workspace('latest');

/** The commands of the API server. */
export function createServerCommands() {
  return new CommandRegistry<{}, ServerCommandHost>()
    .registerCommand(WORKFLOW_LIST_SPEC, async () => {
      const { listWorkflows } = await listCommands();
      return { json: async (context) => listWorkflows(await listStore(context), context) };
    })
    .registerCommand(RESOURCE_LIST_SPEC, async () => {
      const { listResources, listResourcesTable } = await listCommands();
      return {
        json: async (context) => listResources(await listStore(context), context),
        arrow: async (context) => listResourcesTable(await listStore(context), context),
      };
    })
    .registerCommand(CONNECTOR_LIST_SPEC, async () => {
      const { listConnectors } = await listCommands();
      return { json: async (context) => listConnectors(await listStore(context), context) };
    })
    .registerCommand(SECRET_LIST_SPEC, async () => {
      const { listSecrets } =
        await import('@noemata/frames/shared/commands/secret_list_command.ts');
      return { json: async (context) => listSecrets(await listStore(context), context) };
    })
    .registerCommand(RESOURCE_ANALYZE_SPEC, async () => {
      const [{ analyzeResources }, { resourceAnalysisTable }] = await Promise.all([
        import('@noemata/frames/shared/commands/resource_analyze_command.ts'),
        import('@noemata/frames/shared/commands/resource_analysis_table.ts'),
      ]);
      const json = (context: CommandContext<ResourceAnalyzeOptions, never, ServerCommandHost>) =>
        analyzeResources({ ...context, host: analysisHost(context) });
      return {
        json,
        arrow: async (context) => resourceAnalysisTable(await json(context)),
      };
    })
    .registerCommand(WORKFLOW_ENABLE_SPEC, enabled(WORKFLOW_ENABLE_SPEC))
    .registerCommand(WORKFLOW_DISABLE_SPEC, enabled(WORKFLOW_DISABLE_SPEC))
    .registerCommand(RESOURCE_ENABLE_SPEC, enabled(RESOURCE_ENABLE_SPEC))
    .registerCommand(RESOURCE_DISABLE_SPEC, enabled(RESOURCE_DISABLE_SPEC))
    .registerCommand(CONNECTOR_ENABLE_SPEC, enabled(CONNECTOR_ENABLE_SPEC))
    .registerCommand(CONNECTOR_DISABLE_SPEC, enabled(CONNECTOR_DISABLE_SPEC))
    .registerCommand(WORKFLOW_CREATE_SPEC, createWorkflowCommand(latestWorkspace))
    .registerCommand(RESOURCE_CREATE_SPEC, createResourceCommand(latestWorkspace))
    .registerCommand(CONNECTOR_CREATE_SPEC, createConnectorCommand(latestWorkspace))
    .registerCommand(SECRET_CREATE_SPEC, createSecretCommand(latestWorkspace))
    .registerCommand(SECRET_SET_SPEC, createSecretSetCommand(latestWorkspace));
}
