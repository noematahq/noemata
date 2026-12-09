import path from 'node:path';
import type { AppConfig } from '@noemata/app-config/config/app/app_config.ts';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import type { DBChannels } from '@noemata/client/types.ts';
import { assertInstanceId } from '@noemata/workspace/instance_identity.ts';
import type { Logger } from '@noemata/telemetry/logger';
import type { SecretEnvironment } from '@noemata/secrets/server/secret_environment.ts';
import { resolveDeploymentSecurity } from './auth/deployment_security.ts';
import { createDBChannels } from './client/create_db_channels.ts';
import { openSecretEnvironment } from './secrets/secret_environment.ts';
import { ENV_FILE_NAME } from './env/env_file.ts';
import { resolveTenantConfig } from './config/resolve_tenant_config.ts';
import { WatcherPool } from './watchers/watcher_pool.ts';
import {
  createAPIRequestFileLayers,
  type APIRequestFileLayerFactory,
} from './storage/server_file_storage.ts';
import { checkDeploymentAtStartup } from './storage/assert_deployment_servable.ts';
import { startDiskUpdates, type DiskUpdates } from './storage/disk_updates.ts';

export interface DeploymentRuntime {
  readonly config: AppConfig;
  readonly tenant: SingleTenantAppConfig;
  readonly projectDir: string;
  readonly channels: DBChannels;
  readonly watcherPool: WatcherPool;
  readonly fileLayers: APIRequestFileLayerFactory;
  readonly signal: AbortSignal;
  /** Null until reconciliation starts, or when drafts are stored remotely. */
  readonly diskUpdates: DiskUpdates | null;
  /** The environment secret values, or `null` when the tenant does not allow environment secrets. */
  readonly secretEnvironment: SecretEnvironment | null;
  start(): Promise<void>;
  dispose(): Promise<void>;
}

/** Shared deployment resources; the process disposes them after its API and scheduler stop. */
export async function createDeploymentRuntime(options: {
  config: AppConfig;
  projectDir: string;
  logger: Logger;
  /** Cancels startup checks and disk reconciliation; null leaves cancellation to dispose(). */
  signal: AbortSignal | null;
}): Promise<DeploymentRuntime> {
  const { config, projectDir, logger } = options;
  assertInstanceId(config.instance_id, 'instance_id');
  const tenant = await resolveTenantConfig(config, 'default');
  // Refuses a config whose security settings cannot be served.
  resolveDeploymentSecurity(tenant);
  // Opened before the channels, so an unreadable env file leaves nothing to close.
  const secretEnvironment = await openSecretEnvironment({
    // The grant is part of the process's config, which every tenant shares.
    secrets: config.secrets,
    process: process.env,
    envFile: path.join(projectDir, ENV_FILE_NAME),
    logger,
  });
  const channels = createDBChannels({ config, logger });
  const watcherPool = new WatcherPool();
  const lifetime = new AbortController();
  const startupSignal =
    options.signal === null ? lifetime.signal : AbortSignal.any([lifetime.signal, options.signal]);
  const fileLayers = createAPIRequestFileLayers({
    projectDir,
    watcherPool,
    logger,
    signal: lifetime.signal,
  });
  let diskUpdates: DiskUpdates | null = null;
  let starting: Promise<void> | null = null;
  let disposing: Promise<void> | null = null;
  return {
    config,
    tenant,
    projectDir,
    channels,
    watcherPool,
    fileLayers,
    secretEnvironment,
    signal: lifetime.signal,
    // eslint-disable-next-line @noemata/eslint-plugin/no-object-literal-accessor -- one runtime per process
    get diskUpdates() {
      return diskUpdates;
    },
    /** Checks the deployment and starts disk reconciliation once, without starting any API or scheduler. */
    start(): Promise<void> {
      startupSignal.throwIfAborted();
      starting ??= (async () => {
        await checkDeploymentAtStartup({
          config: tenant,
          projectDir,
          channels,
          logger,
          signal: startupSignal,
        });
        startupSignal.throwIfAborted();
        diskUpdates = await startDiskUpdates({
          config: tenant,
          projectDir,
          channels,
          fileLayers,
          watcherPool,
          logger,
          signal: startupSignal,
        });
        startupSignal.throwIfAborted();
      })();
      return starting;
    },
    /** Aborts reconciliation, waits for pending disk writes, and closes shared watchers and DB channels. */
    dispose(): Promise<void> {
      disposing ??= (async () => {
        lifetime.abort();
        await starting?.catch(() => {});
        const errors: unknown[] = [];
        try {
          await diskUpdates?.settled();
        } catch (error) {
          errors.push(error);
        }
        const results = await Promise.allSettled([watcherPool.dispose(), channels.close()]);
        errors.push(
          ...results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : [])),
        );
        if (errors.length > 0) {
          throw new AggregateError(errors, 'Could not close deployment resources');
        }
      })();
      return disposing;
    },
  };
}
