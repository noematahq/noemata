import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunWithAppConfigCallback } from '@noemata/app-bootstrap/run_with_app_config.ts';
import { signalReady } from '@noemata/app-bootstrap/ready_signal.ts';
import { createDeploymentRuntime } from '@noemata/deployment/deployment_runtime.ts';
import type { DeploymentRuntime } from '@noemata/deployment/deployment_runtime.ts';
import { PLACEHOLDER_ENCRYPTION_KEY } from '@noemata/app-config/defaults.ts';
import { testAppSingleTenantConfig } from '@noemata/app-config/testing/test_app_config.ts';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import { ServerLoggerProvider, onShutdown } from '@noemata/telemetry/server';
import { createAPIServer } from '@noemata/noemata-api/api/create_api_server.ts';
import { createWorkflowScheduler } from '@noemata/noemata-scheduler/create_workflow_scheduler.ts';
import { WorkerPoolManager } from '@noemata/workers/worker_pool_manager.ts';
import { withAbort } from '@noemata/std/abort.ts';
import { serve } from './serve.ts';
import { SchedulerUnavailableError } from './process_component_errors.ts';
import type { AssetServer } from './assets/asset_server.ts';

const { runner } = vi.hoisted(() => ({
  runner:
    vi.fn<
      (
        callback: RunWithAppConfigCallback<{ dev: { type: 'boolean'; default: false } }>,
      ) => Promise<void>
    >(),
}));
vi.mock('@noemata/app-bootstrap/run_with_app_config.ts', () => ({ runWithAppConfig: runner }));
vi.mock('@noemata/app-bootstrap/ready_signal.ts', () => ({ signalReady: vi.fn() }));
vi.mock('@noemata/noemata-api/api/create_api_server.ts', () => ({ createAPIServer: vi.fn() }));
vi.mock('@noemata/noemata-scheduler/create_workflow_scheduler.ts', () => ({
  createWorkflowScheduler: vi.fn(),
}));
vi.mock('@noemata/frames/shared/db/create_sql_worker.ts', () => ({ createSQLWorker: vi.fn() }));
vi.mock('@noemata/workflows/server/emit/create_telemetry_worker.ts', () => ({
  createTelemetryWorker: vi.fn(),
}));
vi.mock('@noemata/telemetry/server', async (importOriginal) => ({
  ...(await importOriginal<{
    ServerLoggerProvider: typeof ServerLoggerProvider;
    onShutdown: typeof onShutdown;
  }>()),
  onShutdown: vi.fn(),
}));

const logger = new ServerLoggerProvider({ level: 'fatal' }).get();
const scheduler = { start: vi.fn(), dispose: vi.fn(async (_deadline: AbortSignal) => {}) };
const assets: AssetServer = {
  appShell: async () => '<html></html>',
  register: vi.fn(async () => {}),
};
const createAssetServer = vi.fn(async () => assets);
const createRuntime = createDeploymentRuntime;
const options = {
  dev: false,
  sqlWorkerFilename: new URL('file:///sql_worker.mjs'),
  telemetryWorkerFilename: new URL('file:///telemetry_worker.mjs'),
  agentReadsFilename: new URL('file:///agent_reads.mjs'),
  createAssetServer,
};

function configFor(apiEnabled: boolean, schedulerEnabled: boolean): SingleTenantAppConfig {
  return {
    ...testAppSingleTenantConfig,
    instance_id: 'serve-test',
    fs: { remote: {} },
    db: {
      clickhouse: {
        hosts: 'http://127.0.0.1:8123',
        instance_identity: { basic: { username: 'default', password: '' } },
      },
    },
    coordination: { clickhouse_keeper: {} },
    workers: { enabled: false },
    encryption: { server_key: '0123456789abcdef'.repeat(4), credential_key: null },
    workflows: { enabled: schedulerEnabled },
    api: {
      ...testAppSingleTenantConfig.api,
      server: { ...testAppSingleTenantConfig.api.server, enabled: apiEnabled, port: 0 },
      authentication: 'none',
    },
  };
}

/**
 * `serve` imports the scheduler and the in-memory runtime before it signals that it is ready.
 * In a run of the whole suite those imports can take longer than the default wait of one second.
 */
const READY_WAIT = { timeout: 15_000 };

describe('serve component configuration', () => {
  let config: SingleTenantAppConfig;
  let deployment: DeploymentRuntime;
  let root: FastifyInstance;
  let events: string[];
  let processLifetime: AbortController;

  beforeEach(async () => {
    processLifetime = new AbortController();
    vi.clearAllMocks();
    vi.stubEnv('NOEMATA_TELEMETRY_ROLE', 'test');
    config = configFor(true, true);
    events = [];
    deployment = await createDeploymentRuntime({
      config,
      projectDir: process.cwd(),
      logger,
      signal: null,
    });
    vi.spyOn(deployment, 'start').mockImplementation(async () => {
      events.push('deployment:start');
    });
    const disposeDeployment = deployment.dispose.bind(deployment);
    vi.spyOn(deployment, 'dispose').mockImplementation(async () => {
      events.push('deployment:dispose');
      await disposeDeployment();
    });
    const deploymentModule = await import('@noemata/deployment/deployment_runtime.ts');
    vi.spyOn(deploymentModule, 'createDeploymentRuntime').mockResolvedValue(deployment);
    root = Fastify({ logger: false });
    root.addHook('onClose', async () => {
      events.push('api:dispose');
    });
    vi.mocked(createAPIServer).mockResolvedValue(root);
    vi.mocked(createWorkflowScheduler).mockResolvedValue(scheduler);
    scheduler.dispose.mockImplementation(async () => {
      events.push('scheduler:dispose');
    });
    const destroyWorkers = WorkerPoolManager.prototype.destroy;
    let workersStopped = false;
    vi.spyOn(WorkerPoolManager.prototype, 'destroy').mockImplementation(async function (
      this: WorkerPoolManager,
    ) {
      if (!workersStopped) {
        workersStopped = true;
        events.push('workers:dispose');
      }
      await destroyWorkers.call(this);
    });
    runner.mockImplementation(async (callback) => {
      await callback({
        signal: processLifetime.signal,
        development: null,
        args: {
          values: { dev: false, debug: false, trace: false, silent: false, help: false },
          positionals: [],
        },
        logger,
        config,
        resourceAttributes: null,
      });
    });
  });

  afterEach(async () => {
    processLifetime.abort();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await root.close();
    await deployment.dispose();
  });

  it.each([
    { apiEnabled: true, schedulerEnabled: false },
    { apiEnabled: false, schedulerEnabled: true },
    { apiEnabled: true, schedulerEnabled: true },
    { apiEnabled: false, schedulerEnabled: false },
  ])(
    'starts the configured components: $apiEnabled / $schedulerEnabled',
    async ({ apiEnabled, schedulerEnabled }) => {
      config = configFor(apiEnabled, schedulerEnabled);
      const serving = serve(options);
      await vi.waitFor(() => expect(signalReady).toHaveBeenCalled(), READY_WAIT);
      expect({
        assets: createAssetServer.mock.calls.length,
        api: vi.mocked(createAPIServer).mock.calls.length,
        scheduler: scheduler.start.mock.calls.length,
        ready: vi.mocked(signalReady).mock.calls.length,
        shutdown: vi.mocked(onShutdown).mock.calls.length,
      }).toEqual({
        assets: Number(apiEnabled),
        api: Number(apiEnabled),
        scheduler: Number(schedulerEnabled),
        ready: 1,
        shutdown: Number(apiEnabled || schedulerEnabled),
      });
      const shutdown = vi.mocked(onShutdown).mock.calls[0]?.[0];
      await shutdown?.();
      await serving;
      expect(events.filter((event) => event.endsWith(':dispose'))).toEqual([
        ...(schedulerEnabled ? ['scheduler:dispose'] : []),
        ...(apiEnabled ? ['api:dispose'] : []),
        ...(apiEnabled || schedulerEnabled ? ['deployment:dispose', 'workers:dispose'] : []),
      ]);
    },
  );

  it('starts scheduling with unusable API-only TLS and encryption settings', async () => {
    config = configFor(false, true);
    config.encryption.server_key = PLACEHOLDER_ENCRYPTION_KEY;
    config.api.server.tls = {
      file: { key_path: 'missing-key.pem', cert_path: 'missing-cert.pem' },
    };
    const serving = serve(options);
    await vi.waitFor(() => expect(signalReady).toHaveBeenCalled(), READY_WAIT);
    expect({
      assets: createAssetServer.mock.calls.length,
      scheduler: scheduler.start.mock.calls.length,
    }).toEqual({ assets: 0, scheduler: 1 });
    await vi.mocked(onShutdown).mock.calls[0]?.[0]();
    await serving;
  });

  it('drains the components until the configured grace period ends, then closes shared resources', async () => {
    config = configFor(true, true);
    config.shutdown = { grace_period: '50ms' };
    scheduler.dispose.mockImplementation(async (deadline: AbortSignal) => {
      await new Promise((resolve) => deadline.addEventListener('abort', resolve, { once: true }));
      events.push(`scheduler:deadline:${(deadline.reason as Error).name}`);
    });
    const serving = serve(options);
    await vi.waitFor(() => expect(signalReady).toHaveBeenCalled(), READY_WAIT);
    const [shutdown, shutdownOptions] = vi.mocked(onShutdown).mock.calls[0]!;
    expect(shutdownOptions).toEqual({ wait: 5_050 });
    await shutdown();
    await serving;
    expect(events.filter((event) => event.includes(':d'))).toEqual([
      'api:dispose',
      'scheduler:deadline:TimeoutError',
      'deployment:dispose',
      'workers:dispose',
    ]);
  });

  it('closes the listening API and shared resources when scheduler construction fails', async () => {
    const failure = new Error('scheduler construction failed');
    vi.mocked(createWorkflowScheduler).mockRejectedValueOnce(failure);
    await expect(serve(options)).rejects.toBe(failure);
    expect(events.filter((event) => event.endsWith(':dispose'))).toEqual([
      'api:dispose',
      'deployment:dispose',
      'workers:dispose',
    ]);
    expect(signalReady).not.toHaveBeenCalled();
  });

  it('fails when a scheduler-only process cannot start its scheduler', async () => {
    config = configFor(false, true);
    vi.mocked(createWorkflowScheduler).mockResolvedValueOnce(null);
    await expect(serve(options)).rejects.toSatisfy(SchedulerUnavailableError.is);
    expect(events.filter((event) => event.endsWith(':dispose'))).toEqual([
      'deployment:dispose',
      'workers:dispose',
    ]);
    expect(signalReady).not.toHaveBeenCalled();
  });

  it('preserves the startup error when shared cleanup also fails', async () => {
    const failure = new Error('scheduler construction failed');
    const cleanupFailure = new Error('deployment cleanup failed');
    vi.mocked(createWorkflowScheduler).mockRejectedValueOnce(failure);
    vi.mocked(deployment.dispose).mockRejectedValueOnce(cleanupFailure);
    await expect(serve(options)).rejects.toMatchObject({
      cause: failure,
      errors: [failure, cleanupFailure],
    });
    expect(events.filter((event) => event.endsWith(':dispose'))).toEqual([
      'api:dispose',
      'workers:dispose',
    ]);
  });

  it.each([true, false])(
    'cancels a pending deployment check on shutdown with API enabled: %s',
    async (apiEnabled) => {
      config = configFor(apiEnabled, true);
      await deployment.dispose();
      const entered = Promise.withResolvers<void>();
      const pending = Promise.withResolvers<void>();
      const deploymentChecks =
        await import('@noemata/deployment/storage/assert_deployment_servable.ts');
      vi.spyOn(deploymentChecks, 'checkDeploymentAtStartup').mockImplementationOnce(
        ({ signal }) => {
          entered.resolve();
          return withAbort(pending.promise, signal);
        },
      );
      vi.mocked(createDeploymentRuntime).mockImplementationOnce(async (runtimeOptions) => {
        deployment = await createRuntime(runtimeOptions);
        vi.spyOn(deployment, 'dispose');
        return deployment;
      });
      vi.mocked(createAPIServer).mockImplementationOnce(async () => {
        await deployment.start();
        return root;
      });
      const starting = serve(options);
      const failed = expect(starting).rejects.toMatchObject({ name: 'AbortError' });
      await entered.promise;
      const shutdown = vi.mocked(onShutdown).mock.calls[0]?.[0];
      expect(shutdown).toBeTypeOf('function');
      const stopping = shutdown?.();
      await vi.waitFor(() => expect(deployment.dispose).toHaveBeenCalledOnce());
      await stopping;
      await failed;
      expect(deployment.signal.aborted).toBe(true);
      expect(createWorkflowScheduler).not.toHaveBeenCalled();
      expect(signalReady).not.toHaveBeenCalled();
    },
  );

  it('closes the API and shared resources when listening fails', async () => {
    const failure = new Error('address in use');
    vi.spyOn(root, 'listen').mockRejectedValueOnce(failure);
    await expect(serve(options)).rejects.toBe(failure);
    expect(events.filter((event) => event.endsWith(':dispose'))).toEqual([
      'api:dispose',
      'deployment:dispose',
      'workers:dispose',
    ]);
    expect(createWorkflowScheduler).not.toHaveBeenCalled();
  });

  it('shuts down while asset initialization is pending without listening or starting scheduling', async () => {
    const entered = Promise.withResolvers<void>();
    const assetsReady = Promise.withResolvers<void>();
    vi.mocked(assets.register).mockImplementationOnce(async () => {
      entered.resolve();
      await assetsReady.promise;
    });
    const listen = vi.spyOn(root, 'listen');
    const starting = serve(options);
    const failed = expect(starting).rejects.toMatchObject({ name: 'AbortError' });
    await entered.promise;
    const shutdown = vi.mocked(onShutdown).mock.calls[0]?.[0];
    expect(shutdown).toBeTypeOf('function');
    await shutdown?.();
    await failed;
    expect(events.filter((event) => event.endsWith(':dispose'))).toEqual([
      'api:dispose',
      'deployment:dispose',
      'workers:dispose',
    ]);
    assetsReady.resolve();
    await starting.catch(() => {});
    expect(listen).not.toHaveBeenCalled();
    expect(createWorkflowScheduler).not.toHaveBeenCalled();
    expect(signalReady).not.toHaveBeenCalled();
    await shutdown?.();
    expect(deployment.dispose).toHaveBeenCalledTimes(1);
  });
});
