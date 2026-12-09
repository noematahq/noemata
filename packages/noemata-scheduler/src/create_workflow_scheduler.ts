import { resolveClickHouseClusterName } from '@noemata/specs/model/db/clickhouse_cluster.ts';
import { resolveClickHouseReadOnlyLevel } from '@noemata/specs/model/db/clickhouse_query_settings.ts';
import type { AgentSessionService } from '@noemata/frames/shared/effects/agent_session_service.ts';
import { createHTTPService } from '@noemata/frames/shared/effects/http_service.ts';
import {
  checkWorkflowSelectionAtStartup,
  resolveWorkflowSelection,
} from '@noemata/app-config/config/app/workflow_selection.ts';
import type { Unsubscribe } from '@noemata/std-types/unsubscribe.ts';
import { MemoryFileContentCache } from '@noemata/cwd/layered/content_cache';
import { defaultDatabaseOf } from '@noemata/client/default_database.ts';
import type { InMemoryRuntime } from '@noemata/frames/shared/db/in_memory_engine.ts';
import type { DBChannels } from '@noemata/client/types.ts';
import type { FileStoreArea } from '@noemata/cwd/file_store/areas';
import { resolveFileStoreAreas, WORKFLOW_RETENTION_KEYS } from '@noemata/cwd/file_store/areas';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import { frameStoreOver } from '@noemata/frames/shared/store/open_layered_frame_store.ts';
import { FRAME_STORE_SCOPE } from '@noemata/frames/shared/store/frame_store_scope.ts';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import {
  workflowCommitWindowMs,
  type WorkflowsConfig,
} from '@noemata/app-config/config/app/workflows_config.ts';
import { assertInstanceId } from '@noemata/workspace/instance_identity.ts';
import { sleep } from '@noemata/std/abort.ts';
import { ensureError } from '@noemata/std/error.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { createWorkflowEventEmitter } from '@noemata/workflows/server/emit/workflow_event_emitter.ts';
import type { TelemetryDeliveryTask } from '@noemata/workflows/server/emit/telemetry_worker_types.ts';
import { InProcessWorkflowExecutorPool } from '@noemata/workflows/server/executor/in_process_workflow_executor_pool.ts';
import { WorkflowRuntimeHost } from '@noemata/frames/shared/workflows/runtime/workflow_runtime_host.ts';
import { FileWorkflowStore } from '@noemata/workflows/server/store/file_workflow_store.ts';
import { DEFAULT_MAX_CONCURRENT_RUNS } from '@noemata/workflows/server/executor/workflow_executor_pool.ts';
import { WorkflowScheduler } from '@noemata/workflows/server/scheduler/workflow_scheduler.ts';
import { resolveOTLPUpstream } from '@noemata/deployment/telemetry/resolve_otlp_upstream.ts';
import { getInstanceIdentityAuth } from '@noemata/deployment/auth/instance_identity.ts';
import type { WatcherPool } from '@noemata/deployment/watchers/watcher_pool.ts';
import {
  createServerFileStorage,
  type OpenWorkingDirectory,
} from '@noemata/deployment/storage/server_file_storage.ts';
import {
  createLocalAreaStorage,
  type AreaStorage,
} from '@noemata/deployment/storage/local_area_storage.ts';
import { openCredentialRecords } from '@noemata/deployment/secrets/open_credential_records.ts';
import { openCredentialStores } from '@noemata/deployment/secrets/open_credential_stores.ts';
import {
  createCredentialClient,
  type CredentialStoreAccess,
} from '@noemata/secrets/server/create_credential_client.ts';
import type { CredentialStore } from '@noemata/secrets/server/credential_store.ts';
import type { SecretEnvironment } from '@noemata/secrets/server/secret_environment.ts';
import { createHTTPTransport } from '@noemata/deployment/http/create_http_transport.ts';
import { createSecretCapability } from '@noemata/deployment/secrets/create_secret_capability.ts';
import { unavailableCommandRunner } from '@noemata/frames/shared/commands/unavailable_command_runner.ts';
import {
  frameStoreWorkflowSource,
  listServedWorkflows,
  selectedDefinitions,
} from './frame_store_workflow_source.ts';

// `resolveFileStoreAreas` reads the authored `workflows` config by key; this
// fails to compile if the schema renames one.
void (WORKFLOW_RETENTION_KEYS satisfies readonly (keyof WorkflowsConfig)[]);

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFINITION_CACHE_BYTES = 32 * 1024 * 1024;
const DEFINITION_CACHE_ENTRY_BYTES = 4 * 1024 * 1024;
/** How long to wait before retrying when the definitions cannot be listed at start. */
const START_RETRY_MS = 30_000;

/** Scheduling lifecycle; the caller starts it after deployment checks and disposes it before shared resources. */
export interface WorkflowScheduling {
  /**
   * Opens the definitions of the published revision and starts the
   * scheduler. Returns at once, so boot does not wait for the database. While
   * the definitions cannot be listed, it logs a warning and tries again every
   * 30 seconds until {@link dispose}.
   */
  start(): void;
  /**
   * Stops scheduling and waits for the runs in flight to finish and commit
   * until `deadline` aborts, then aborts the remaining runs and tears down
   * whatever {@link start} built, or the parts built at construction.
   * Idempotent: later calls return the first call's promise.
   */
  dispose(deadline: AbortSignal): Promise<void>;
}

/**
 * Retention for expired coordination rows. Current-state records are excluded
 * from coordination sweeping. `null` disables sweeping when no area expires.
 */
function coordinationSweepRetainMs(areas: readonly FileStoreArea[]): number | null {
  const days = areas.flatMap((area) =>
    'expire_after' in area.retention ? [area.retention.expire_after.days] : [],
  );
  return days.length === 0 ? null : Math.max(...days) * DAY_MS;
}

/**
 * Builds scheduling over shared deployment resources. Returns null when scheduling is disabled,
 * the DB backend is unsupported, or no coordinator is available. Scheduled runs connect as
 * the database instance identity.
 * The caller owns startup, shutdown, shared channels, and disk watchers.
 */
export async function createWorkflowScheduler(options: {
  inMemory?: InMemoryRuntime;
  createTelemetryDelivery?: () => TelemetryDeliveryTask;
  channels: DBChannels;
  config: SingleTenantAppConfig;
  /** The server's project directory, which contains the draft when the draft is on disk. */
  projectDir: string;
  logger: Logger;
  /** The server's shared disk watchers — the change source under `fs.local`. */
  watcherPool: WatcherPool;
  /** The environment secret values, or `null` when the server does not allow environment secrets. */
  secretEnvironment: SecretEnvironment | null;
  /** Starts the sessions of `@expr/agent_session` steps, or denies them on a host without an agent. */
  agentSessions: AgentSessionService;
  /**
   * The telemetry handle's resource attributes — the identity default-resource
   * emitted records carry; `null` when telemetry is disabled.
   */
  resourceAttributes: Record<string, unknown> | null;
}): Promise<WorkflowScheduling | null> {
  const { channels, config, projectDir, watcherPool, secretEnvironment } = options;
  const logger = options.logger.child('workflow_scheduler');

  if (config.workflows.enabled !== true) {
    logger.info('Workflow scheduling disabled: workflows.enabled is not true');
    return null;
  }
  checkWorkflowSelectionAtStartup(config);
  const db = fromExternalVariant(config.db);
  if (db.type !== 'clickhouse') {
    logger.info(`Workflow scheduling disabled: unsupported backend "${db.type}"`);
    return null;
  }
  const auth = getInstanceIdentityAuth(config.db);

  const [
    { ClickHouseConnection },
    { createClickHouseDBEngine },
    { fileResourceLedger },
    { createWorkflowCommandRunner },
  ] = await Promise.all([
    import('@noemata/clickhouse/client/connection.ts'),
    import('@noemata/clickhouse/shared/db/create_clickhouse_db_runtime.ts'),
    import('@noemata/clickhouse/shared/db/resources/resource_ledger_store.ts'),
    import('./workflow_commands.ts'),
  ]);
  const channel = await channels.for(config.db);
  const connection = channel.as({ auth, database: defaultDatabaseOf(config.db) });
  if (!(connection instanceof ClickHouseConnection)) {
    logger.info('Workflow scheduling disabled: expected a ClickHouse connection');
    return null;
  }
  const coordinator = connection.coordination;
  if (coordinator === null) {
    logger.info('Workflow scheduling disabled: the connection has no coordinator');
    return null;
  }
  // The boot refused a selection this instance cannot run.
  const selection = resolveWorkflowSelection(config);
  assertInstanceId(config.instance_id, 'instance_id');
  const selected = selectedDefinitions(selection, config.instance_id);
  const areas = resolveFileStoreAreas(config.workflows);
  // One identity for this instance across the schema claim and the run and
  // workflow leases.
  const holder = crypto.randomUUID();
  // The server's lifetime as far as scheduling is concerned: aborts a start
  // still waiting on the store when the server closes.
  const lifetime = new AbortController();
  // Storage remains available until scheduler shutdown finishes in-flight work.
  const storageLifetime = new AbortController();
  // The credential stores may provision the local key file. The records and
  // the file storage only build clients, so the three open concurrently.
  const [credentials, credentialRecords, storage] = await Promise.all([
    openCredentialStores({
      config,
      projectDir,
      coordinator: async () => coordinator,
      signal: storageLifetime.signal,
    }),
    // Statuses need no credential key, so the secret catalog reads them from the records.
    openCredentialRecords({ config, projectDir, coordinator: async () => coordinator }),
    createServerFileStorage({
      fs: config.fs,
      deployment: config.deployment.name,
      projectDir,
      areas,
      coordinator,
      username: auth.username,
      openFileStore: (store) => connection.storage(config.deployment.name).fileStore(store),
      watcherPool,
      logger,
      signal: storageLifetime.signal,
    }),
  ]);
  // Local workflows in an `fs.remote` disk draft use disk-backed state.
  // Other selections use the deployment's configured coordinator and storage.
  const state: AreaStorage =
    'remote' in config.fs && selection === 'local'
      ? createLocalAreaStorage({
          projectDir,
          areas,
          deployment: config.deployment.name,
        })
      : { coordinator, areaLayers: storage.areaLayers, housekeeping: storage.housekeeping };
  const dbEngine = createClickHouseDBEngine({
    cache: null,
    inMemory: options.inMemory ?? null,
    dispatch: connection.dispatch,
    connection: {
      url: new URL(db.value.hosts),
      database: defaultDatabaseOf(config.db),
      fetch: connection.fetch,
    },
    logger,
    deployment: config.deployment.name,
    ledger: fileResourceLedger({
      layers: storage.areaLayers,
      database: defaultDatabaseOf(config.db),
      signal: storageLifetime.signal,
    }),
    requestTimeoutSeconds: db.value.request_timeout ?? null,
    readOnlyLevel: resolveClickHouseReadOnlyLevel(db.value.readonly),
    clusterName: resolveClickHouseClusterName(db.value.cluster),
    querySettings: db.value.query_settings ?? null,
  });
  // Current-state records are excluded by the durable coordinator's sweep.
  const sweepRetainMs = coordinationSweepRetainMs(areas);
  const housekeeping = async (signal: AbortSignal) => {
    await state.housekeeping?.(signal);
    if (sweepRetainMs !== null) {
      await state.coordinator.sweep(sweepRetainMs, signal);
    }
  };
  /**
   * Opens the working directory the frame store reads definitions from. Runs
   * at `start`, never at boot; rejects while the definitions cannot be listed,
   * which `start` retries.
   */
  const openDefinitions = () =>
    storage.openWorkingDirectory({
      scope: FRAME_STORE_SCOPE,
      // One identity owns the scheduler, so cached contents bypass no access check.
      contents: new MemoryFileContentCache({
        maxBytes: DEFINITION_CACHE_BYTES,
        maxEntryBytes: DEFINITION_CACHE_ENTRY_BYTES,
      }),
      onRefreshError: (error) =>
        logger.warn(error, 'Workflow definitions could not be listed after a change'),
      draft: selected.draft,
    });
  // Every emitted record posts to the collector the OTLP proxy already
  // forwards to, carrying the server's own resource identity unless the emit
  // authored one. Shutdown drains the posts still in flight.
  const upstream = resolveOTLPUpstream(config.telemetry);
  const deliveryLifetime = new AbortController();
  const emitter = createWorkflowEventEmitter({
    upstream,
    resourceAttributes: options.resourceAttributes,
    logger,
    signal: deliveryLifetime.signal,
    queue: config.workflows?.delivery,
    worker: upstream === null ? undefined : options.createTelemetryDelivery?.(),
  });
  // One number for admission and evaluation: the dispatcher admits this many
  // runs at once, so the pool's own bound is never reached.
  const capacity = config.workflows?.max_concurrent_runs ?? DEFAULT_MAX_CONCURRENT_RUNS;
  // The deployment was checked at boot, so a listing that fails here is transient.
  const startOnce = async (): Promise<Running | null> => {
    let definitions: OpenWorkingDirectory | null = null;
    while (definitions === null) {
      if (lifetime.signal.aborted) {
        return null;
      }
      try {
        definitions = await openDefinitions();
      } catch (error) {
        if (lifetime.signal.aborted) {
          return null;
        }
        logger.warn(
          ensureError(error),
          `Workflow definitions cannot be listed; retrying in ${START_RETRY_MS / 1000}s`,
        );
        await sleep(START_RETRY_MS, lifetime.signal).catch(() => {});
      }
    }
    const { directory } = definitions;
    dbEngine.setRevision(definitions.revision());
    // Refresh notifies subscribers before the scheduler lists workflows.
    const unfollow = directory.subscribe(() => dbEngine.setRevision(definitions.revision()));
    // The store follows every refresh: the watcher's, and the one each tick runs before it lists.
    // Secret catalog rows read the records of the stores that workflow runs use.
    const credentialClient = createCredentialClient({
      records: credentialRecords,
      stores: {
        local: storeAccess(credentials.local),
        shared: storeAccess(credentials.shared),
      },
      environment: secretEnvironment,
    });
    const store = frameStoreOver(directory, {
      ...selected.store,
      dialect: dbEngine.viewDialect,
      credentials: credentialClient,
    });
    const workflowStore = new FileWorkflowStore({
      retention: config.workflows,
      layers: state.areaLayers,
      signal: storageLifetime.signal,
    });
    // The scheduler and the pool read their instance nodes from one runtime host.
    const host = new WorkflowRuntimeHost(dbEngine, store);
    const pool = new InProcessWorkflowExecutorPool({
      host,
      workspace: store,
      concurrency: capacity,
      services: {
        log: (record) => {
          logger[record.level](
            { runId: record.runId, stepIndex: record.stepIndex },
            record.message ?? `workflow step ${record.stepIndex}`,
          );
        },
        emit: { send: emitter.emit, available: upstream !== null },
        agentSessions: options.agentSessions,
        // Commands change the deployment's resources, which only the
        // scheduler of its shared workflows may do.
        commands:
          selection === 'local'
            ? unavailableCommandRunner
            : createWorkflowCommandRunner({
                connection,
                coordinator,
                history: storage.history,
                areaLayers: storage.areaLayers,
                deployment: config.deployment.name,
                database: defaultDatabaseOf(config.db),
                credentials: credentialClient,
                logger,
              }),
        http: createHTTPService(
          createHTTPTransport(config.workflows.http),
          createSecretCapability(secretEnvironment, credentials.shared, credentials.local),
        ),
      },
    });

    const source = frameStoreWorkflowSource(store, host, {
      selection,
      instanceId: config.instance_id,
      logger,
    });
    const scheduler = new WorkflowScheduler({
      source: {
        ...source,
        // One listing per tick. A refresh that finds changes updates the frame
        // store before the workflows are listed; a failed listing fails the
        // tick, so nothing is scheduled from a tree that could not be read.
        listWorkflows: listServedWorkflows(async () => {
          await directory.refresh(lifetime.signal);
          return source.listWorkflows();
        }),
      },
      store: workflowStore,
      pool,
      // Shared workflows use the deployment coordinator: local by default or
      // KeeperMap when configured. Local workflows in an `fs.remote` disk
      // draft use the project's SQLite coordinator.
      coordinator: state.coordinator,
      logger,
      holder,
      capacity,
      commitWindowMs: workflowCommitWindowMs(config.workflows ?? {}),
      housekeeping,
      drain: emitter.close,
    });
    scheduler.start();
    return { definitions, unfollow, store, host, scheduler, pool };
  };

  let starting: Promise<Running | null> | null = null;
  let disposing: Promise<void> | null = null;
  return {
    start() {
      starting ??= startOnce();
    },
    dispose(deadline) {
      disposing ??= (async () => {
        lifetime.abort();
        try {
          const running = await starting;
          try {
            await running?.scheduler.drain(deadline);
          } finally {
            // Runs admitted before shutdown still read their instances and resolve
            // views, so the runtime host and the store outlive the scheduler.
            running?.host[Symbol.dispose]();
            running?.store.dispose();
            running?.unfollow();
            await Promise.allSettled([running?.definitions.close(), running?.pool.dispose()]);
          }
        } finally {
          try {
            await emitter.close();
          } finally {
            deliveryLifetime.abort();
            storageLifetime.abort();
            storage.dispose();
            // No run is left to execute a statement on the engine.
            dbEngine[Symbol.dispose]();
          }
        }
      })();
      return disposing;
    },
  };
}

/** What `start` built, torn down in reverse by `dispose`. */
interface Running {
  pool: InProcessWorkflowExecutorPool;
  definitions: OpenWorkingDirectory;
  /** Ends the directory subscription. */
  unfollow: Unsubscribe;
  store: FrameStore;
  /** The node host of the instance nodes that the scheduler plans and the pool runs. */
  host: WorkflowRuntimeHost;
  scheduler: WorkflowScheduler;
}

/** Store access over a store the scheduler has already opened, or `null` without one. */
function storeAccess(store: CredentialStore | null): CredentialStoreAccess | null {
  return store === null ? null : (use) => use(store);
}
