import path from 'node:path';
import type { ClickHouseCoordination } from '@noemata/clickhouse/client/channel.ts';
import type { ClickHouseConnection } from '@noemata/clickhouse/client/connection.ts';
import type { ClickHouseFileStoreClient } from '@noemata/clickhouse/fs/create_clickhouse_file_store_client.ts';
import { isAccessDeniedError } from '@noemata/clickhouse/shared/clickhouse_errors.ts';
import { DeploymentHistory, type DeploymentHistoryReads } from '@noemata/cwd/deployment/history';
import { FileStoreRevisionTrees } from '@noemata/cwd/deployment/file_store_revision_trees';
import { FileStoreWorkingDirectory } from '@noemata/cwd/file_store';
import { createAreaLayers, type AreaFileLayer } from '@noemata/cwd/file_store/area_layers';
import { resolveFileStoreAreas, type FileStoreArea } from '@noemata/cwd/file_store/areas';
import { DiskRevisionTrees } from '@noemata/cwd/host/disk_revision_trees';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import {
  LocalCoordinationRequiredError,
  RemoteCoordinationRequiredError,
} from '@noemata/deployment/client/coordination_errors.ts';
import { localCoordinationDirectory } from '@noemata/deployment/client/local_coordination_directory.ts';
import { DISK_REVISION_TREES_DIR } from '@noemata/deployment/storage/open_deployment.ts';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';
import { someError } from '@noemata/std/error.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { ProjectDB } from '../db/project_db.ts';
import { ProjectDBUnavailableError } from '../db/project_db_errors.ts';
import { FileStoreAuthError } from '../db/project_file_store_errors.ts';
import { resolveFileStoreTarget } from '../db/resolve_file_store_target.ts';
import { getProjectPaths } from '../project_paths.ts';
import { worktreeScopedConfig } from '../worktree_scope.ts';
import { deriveDeploymentName } from './deployment_name.ts';

export interface WithProjectDeploymentOptions {
  /** The project's ClickHouse, which opens the file store's connection. */
  db: ProjectDB;
  /**
   * `publishing` lets `publish`, `fetch` and `resolve` read a head below this
   * build's oldest served schema version. `serving` rejects that head.
   */
  reads: DeploymentHistoryReads;
  /** Cancels the deployment's reads and writes. */
  signal: AbortSignal;
}

/** The project deployment opened by the CLI. */
export interface ProjectDeployment {
  history: DeploymentHistory;
  areaLayers: readonly AreaFileLayer[];
  areas: readonly FileStoreArea[];
  /** Holds the head and the other atomic areas. */
  coordinator: Coordinator;
  /** Creates the coordination storage required by the selected backend. Idempotent. */
  ensureCoordination(signal: AbortSignal): Promise<void>;
  /** The file store the deployment is in, or `null` for a disk deployment. */
  fileStore: ClickHouseFileStoreClient | null;
  /** The current username used for revision records. */
  username: string;
}

/**
 * Opens the project deployment and passes it to `fn`. `db` closes its
 * ClickHouse connections.
 */
export async function withProjectDeployment<T>(
  options: WithProjectDeploymentOptions,
  fn: (deployment: ProjectDeployment) => Promise<T>,
): Promise<T> {
  const { db, reads, signal } = options;
  const { project, logger } = db;
  // Use the same worktree scope as the generated server config.
  const config = worktreeScopedConfig(project);
  const areas = resolveFileStoreAreas(config.workflows);
  const mode = config.fs ? fromExternalVariant(config.fs).type : 'unset';

  if (mode === 'local') {
    const deployment = deriveDeploymentName(config, project.worktreeName);
    const coordinator = new LocalCoordinator({
      directory: await resolveLocalCoordinationDirectory(db, deployment),
    });
    const areaLayers = createAreaLayers({
      coordinator,
      files: new HostWorkingDirectory({ cwd: project.dir }),
      areas,
    });
    return fn({
      history: new DeploymentHistory({
        deployment,
        reads,
        layers: areaLayers,
        trees: new DiskRevisionTrees({
          directory: path.join(project.dir, DISK_REVISION_TREES_DIR),
        }),
        signal,
      }),
      areaLayers,
      areas,
      coordinator,
      // The local coordinator creates its SQLite database on first use.
      ensureCoordination: async () => {},
      fileStore: null,
      username: db.currentUser().username,
    });
  }

  const { deployment } = resolveFileStoreTarget(config, project.worktreeName);
  const { connection, clickhouse, access } = await db.connect({
    requestTimeout: null,
    coordination: () => resolveCoordination(db, { deployment, remote: mode === 'remote' }),
  });
  logger.debug(() => `deployment: ${clickhouse.hosts} database=${deployment}`);

  const coordinator = coordinatorOf(connection, clickhouse.hosts);
  try {
    const fileStore = await connection.storage(deployment).fileStore({ areas });
    const areaLayers = createAreaLayers({
      coordinator,
      files: new FileStoreWorkingDirectory({ fileStore }),
      areas,
    });
    return await fn({
      history: new DeploymentHistory({
        deployment,
        reads,
        layers: areaLayers,
        trees: new FileStoreRevisionTrees({ fileStore }),
        signal,
      }),
      areaLayers,
      areas,
      coordinator,
      ensureCoordination: (signal) => connection.ensureCoordinationSchema(signal),
      fileStore,
      username: access.user.username,
    });
  } catch (error) {
    // Account validation does not check write grants. ClickHouse can reject a
    // write batch here when the account lacks permission.
    if (someError(error, isAccessDeniedError)) {
      throw new FileStoreAuthError('insufficient_grants', access.user.username, {
        cause: error,
      });
    }
    throw error;
  }
}

/**
 * Returns the configured coordinator for the deployment. Keeper statements
 * use the command connection's credentials. Local coordination uses the
 * server's configured directory and is available only with `fs: local`.
 */
async function resolveCoordination(
  db: ProjectDB,
  options: { deployment: string; remote: boolean },
): Promise<ClickHouseCoordination> {
  const { deployment, remote } = options;
  const config = await db.serverConfig();
  if ('clickhouse_keeper' in config.coordination) {
    return { clickhouse_keeper: { database: deployment } };
  }
  if (remote) {
    throw new RemoteCoordinationRequiredError();
  }
  return {
    local: { directory: localDirectory(db.project, config.coordination.local.path, deployment) },
  };
}

/** Returns the configured local coordination directory. Throws when the server config selects Keeper. */
async function resolveLocalCoordinationDirectory(
  db: ProjectDB,
  deployment: string,
): Promise<string> {
  const config = await db.serverConfig();
  if ('clickhouse_keeper' in config.coordination) {
    throw new LocalCoordinationRequiredError();
  }
  return localDirectory(db.project, config.coordination.local.path, deployment);
}

/** Returns the local coordinator directory for `deployment`. */
function localDirectory(
  project: Project,
  configured: string | undefined,
  deployment: string,
): string {
  const base = configured ?? getProjectPaths(project).coordinationDir;
  return localCoordinationDirectory(path.resolve(project.dir, base), deployment);
}

function coordinatorOf(connection: ClickHouseConnection, hosts: string): Coordinator {
  if (connection.coordination === null) {
    throw new ProjectDBUnavailableError(`The channel to ${hosts} has no coordinator.`);
  }
  return connection.coordination;
}
