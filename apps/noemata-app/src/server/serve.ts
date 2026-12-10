import { nativeWorkerBackend } from '@noemata/workers/native_worker_backend.ts';
import { runWithAppConfig } from '@noemata/app-bootstrap/run_with_app_config.ts';
import { signalReady } from '@noemata/app-bootstrap/ready_signal.ts';
import { TELEMETRY_ROLE_ENV } from '@noemata/telemetry/server/config/resolve_server_telemetry_config.ts';
import {
  getWorktreeName,
  getWorktreePortOffset,
  resolveServerPort,
  SERVER_BASE_PORT,
} from '@noemata/workspace/worktree.ts';
import { onShutdown } from '@noemata/telemetry/server';
import { ATTR_NOEMATA_DEPLOYMENT_NAME } from '@noemata/telemetry/semconv';
import { WorkerPoolManager } from '@noemata/workers/worker_pool_manager.ts';
import { validateWorkerPoolConfig } from '@noemata/workers/resolve_worker_kind.ts';
import { resolveServerProjectDir } from '@noemata/app-config/config_files.ts';
import { draftsOnDisk } from '@noemata/app-config/config/app/fs_config.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { withAbort, withDeadline } from '@noemata/std/abort.ts';
import { describeError } from '@noemata/std/error.ts';
import {
  SHUTDOWN_EXIT_HEADROOM_MS,
  shutdownGracePeriodMs,
} from '@noemata/app-config/config/app/shutdown_config.ts';
import { createDeploymentRuntime } from '@noemata/deployment/deployment_runtime.ts';
import { assertLocalWorkspaceRoot } from '@noemata/deployment/watchers/assert_local_workspace_root.ts';
import type { SQLWorkerArena } from '@noemata/frames/shared/db/sql_worker_arena.ts';
import { AgentSessionServiceSlot } from '@noemata/frames/shared/effects/agent_session_service.ts';
import { NOEMATA_UI_ROOT_DIR } from '../shared/root_dir.ts';
import { assertUsableEncryptionKey } from './assert_encryption_key.ts';
import { openServerWarning, plainHTTPLoginWarning } from './open_server_warning.ts';
import { serverSQLInlineBelowCells, serverWorkerPoolConfig } from './server_worker_pool_config.ts';
import { startProcessComponents } from './process_components.ts';
import type { AssetServer } from './assets/asset_server.ts';

export interface ServeOptions {
  /** Selects the development or production asset implementation and the matching CLI flag. */
  readonly dev: boolean;
  readonly sqlWorkerFilename: URL;
  readonly telemetryWorkerFilename: URL;
  /** The entry script of the process that reads the agent's models and stored sessions. */
  readonly agentReadsFilename: URL;
  readonly createAssetServer: (appRoot: string) => AssetServer | Promise<AssetServer>;
}

/** Composes the enabled HTTP API and workflow scheduler with one deployment and worker lifetime. */
export async function serve({
  dev: servesDev,
  createAssetServer,
  sqlWorkerFilename,
  telemetryWorkerFilename,
  agentReadsFilename,
}: ServeOptions): Promise<void> {
  process.env[TELEMETRY_ROLE_ENV] ??= 'server';
  await runWithAppConfig(
    async ({ args, logger, config, resourceAttributes }) => {
      if (args.values.dev !== servesDev) {
        throw new Error(
          servesDev
            ? 'This entry point serves the UI from source. Run the prebuilt server bundle (`noemata compose up --prod`) for production.'
            : 'This is the prebuilt production server. Run `pnpm dev` (or `noemata compose up --dev`) for development.',
        );
      }
      const apiEnabled = config.api.server.enabled;
      const schedulerEnabled = config.workflows.enabled === true;
      if (!apiEnabled && !schedulerEnabled) {
        logger.info('No process components enabled');
        signalReady();
        return;
      }
      const projectDir = resolveServerProjectDir();
      const diskMode = draftsOnDisk(config.fs) ? fromExternalVariant(config.fs).type : null;
      if (diskMode !== null) {
        assertLocalWorkspaceRoot(diskMode, projectDir);
        logger.info(`fs.${diskMode}: serving workspace from ${projectDir}`);
      }
      const componentLifetime = new AbortController();
      const deployment = await createDeploymentRuntime({
        config,
        projectDir,
        logger,
        signal: componentLifetime.signal,
      });
      const workerLifetime = new AbortController();
      // The scheduler creates the arena before it registers the SQL task, which creates the pool.
      let sqlArena: SQLWorkerArena | null = null;
      const workers = new WorkerPoolManager(serverWorkerPoolConfig(config.workers), {
        backend: nativeWorkerBackend,
        resources: (kind) => (kind === 'sql' ? (sqlArena?.resources ?? null) : null),
        signal: workerLifetime.signal,
      });
      const disposeShared = async () => {
        try {
          await deployment.dispose();
        } finally {
          workerLifetime.abort();
          await workers.destroy();
          sqlArena?.dispose();
        }
      };
      // The API server owns the agent sessions; the scheduler's steps start sessions through it.
      const agentSessionService = new AgentSessionServiceSlot();
      const starting = startProcessComponents({
        signal: componentLifetime.signal,
        apiEnabled,
        schedulerEnabled,
        startAPI: async () => {
          assertUsableEncryptionKey({ key: config.encryption.server_key, dev: servesDev });
          for (const warning of [
            openServerWarning(deployment.tenant),
            plainHTTPLoginWarning(deployment.tenant),
          ]) {
            if (warning !== null) {
              logger.warn(warning);
            }
          }
          const [
            { createAPIServer },
            { resolveServerCertificate },
            { registerVaryAcceptEncodingHook },
            { listenOnHost },
            assets,
          ] = await Promise.all([
            import('@noemata/noemata-api/api/create_api_server.ts'),
            import('@noemata/noemata-api/tls.ts'),
            import('@noemata/noemata-api/register_vary_accept_encoding_hook.ts'),
            import('@noemata/noemata-api/api/listen_on_host.ts'),
            createAssetServer(NOEMATA_UI_ROOT_DIR),
          ]);
          componentLifetime.signal.throwIfAborted();
          const certificate = config.api.server.tls
            ? resolveServerCertificate(config.api.server.tls)
            : undefined;
          const root = await createAPIServer({
            logger,
            deployment,
            http2: certificate ? { tls: certificate, dev: servesDev } : undefined,
            appShell: assets.appShell,
            agentReadsFilename,
            agentSessionService,
          });
          try {
            componentLifetime.signal.throwIfAborted();
            registerVaryAcceptEncodingHook(root);
            await withAbort(assets.register(root), componentLifetime.signal);
            componentLifetime.signal.throwIfAborted();
            const configuredPort = config.api.server.port;
            const port = servesDev
              ? resolveServerPort(configuredPort, getWorktreePortOffset(getWorktreeName()))
              : configuredPort === 'auto'
                ? SERVER_BASE_PORT
                : configuredPort;
            config.api.server.port = port;
            const host = config.api.server.hostname;
            await listenOnHost(root, {
              host,
              port,
              onUnbound: ({ address, error }) =>
                logger.warn(
                  `The server does not accept connections on ${address}:${port}, an address of ${host}: ${describeError(error)}`,
                ),
              signal: componentLifetime.signal,
            });
            logger.info(`API ready at ${certificate ? 'https' : 'http'}://${host}:${port}`);
          } catch (error) {
            try {
              await root.close();
            } catch (cleanupError) {
              throw new AggregateError([error, cleanupError], 'API startup and cleanup failed', {
                // The startup error is the cause; the cleanup error is in `errors`.
                // eslint-disable-next-line preserve-caught-error
                cause: error,
              });
            }
            throw error;
          }
          // Fastify stops accepting connections and waits for open requests.
          // `preClose` ends the change streams.
          return { dispose: () => root.close() };
        },
        startScheduler: async () => {
          const [
            { createWorkflowScheduler },
            { createClickHouseInMemoryRuntime },
            { createTelemetryWorker },
            { createServerSQLArena },
          ] = await Promise.all([
            import('@noemata/noemata-scheduler/create_workflow_scheduler.ts'),
            import('@noemata/clickhouse/shared/db/create_clickhouse_in_memory_runtime.ts'),
            import('@noemata/workflows/server/emit/create_telemetry_worker.ts'),
            import('./server_shared_memory.ts'),
          ]);
          componentLifetime.signal.throwIfAborted();
          const workerPools = serverWorkerPoolConfig(config.workers);
          validateWorkerPoolConfig(workerPools, 'workers.server');
          sqlArena = createServerSQLArena(config.shared_memory, workerPools);
          await deployment.start();
          const scheduler = await createWorkflowScheduler({
            channels: deployment.channels,
            config: deployment.tenant,
            projectDir,
            logger,
            watcherPool: deployment.watcherPool,
            secretEnvironment: deployment.secretEnvironment,
            agentSessions: agentSessionService.service,
            resourceAttributes,
            inMemory: createClickHouseInMemoryRuntime(workers, {
              filename: sqlWorkerFilename,
              inlineBelowCells: serverSQLInlineBelowCells(config.workers),
              arena: sqlArena,
              signal: workerLifetime.signal,
            }),
            createTelemetryDelivery: () =>
              createTelemetryWorker(workers, { filename: telemetryWorkerFilename }),
          });
          if (!componentLifetime.signal.aborted) {
            scheduler?.start();
          }
          return scheduler;
        },
      });
      const gracePeriodMs = shutdownGracePeriodMs(config.shutdown);
      let stopping: Promise<void> | null = null;
      const stopped = Promise.withResolvers<void>();
      const stop = (): Promise<void> => {
        componentLifetime.abort();
        stopping ??= (async () => {
          const components = await starting.catch(() => null);
          try {
            await withDeadline(null, gracePeriodMs, async (deadline) => {
              await components?.dispose(deadline);
            });
          } finally {
            await disposeShared();
          }
        })();
        // Resolve on either outcome; the callback rethrows a failure from `stopping`.
        stopping.then(stopped.resolve, stopped.resolve);
        return stopping;
      };
      // `exit-hook` waits for the longest hook, allowing the drain and shared
      // teardown to finish before the force exit.
      onShutdown(stop, { wait: gracePeriodMs + SHUTDOWN_EXIT_HEADROOM_MS });
      try {
        await starting;
        componentLifetime.signal.throwIfAborted();
      } catch (error) {
        try {
          await stop();
        } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], 'Process startup and cleanup failed', {
            // The startup error is the cause; the cleanup error is in `errors`.
            // eslint-disable-next-line preserve-caught-error
            cause: error,
          });
        }
        throw error;
      }
      signalReady();
      // Keep the process alive until shutdown finishes so the harness can
      // flush telemetry after shared resources close.
      await stopped.promise;
      await stopping;
    },
    {
      telemetry: { serviceName: 'noemata-server', trace: 'new' },
      appConfigAttributes: (config) => ({ [ATTR_NOEMATA_DEPLOYMENT_NAME]: config.deployment.name }),
      allowPositionals: true,
      allowNegative: true,
      options: {
        dev: { type: 'boolean', default: servesDev },
      },
    },
  );
}
