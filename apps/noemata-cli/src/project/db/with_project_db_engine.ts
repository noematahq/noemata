import type { ClickHouseConnection } from '@noemata/clickhouse/client/connection.ts';
import {
  fileResourceLedger,
  NO_RESOURCE_LEDGER,
  resourceLedgerLayers,
  type ResourceLedgerReader,
} from '@noemata/clickhouse/shared/db/resources/resource_ledger_store.ts';
import { FileStoreWorkingDirectory } from '@noemata/cwd/file_store';
import { resolveFileStoreAreas } from '@noemata/cwd/file_store/areas';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { ClickHouseQuerySettings } from '@noemata/clickhouse/shared/db/clickhouse_dispatch.ts';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { isMissingEnvError } from '../../services/service_start.ts';
import { deriveDeploymentName } from '../deployment/deployment_name.ts';
import { worktreeScopedConfig } from '../worktree_scope.ts';
import type { ProjectDB } from './project_db.ts';
import { ProjectDBUnavailableError } from './project_db_errors.ts';
import { FileStoreAuthError } from './project_file_store_errors.ts';

export interface WithProjectDBEngineOptions {
  db: ProjectDB;
  /** ClickHouse settings sent with each query. */
  querySettings?: ClickHouseQuerySettings;
}

/**
 * Opens a ClickHouse frame engine and passes it to `fn`. `db` closes the
 * engine's connection. Missing or rejected credentials are reported as an
 * unavailable backend.
 *
 * TODO(backend-agnostic): Resolve the engine from the project's configured
 * backend. This helper currently creates a ClickHouse engine and resource
 * ledger.
 */
export async function withProjectDBEngine<T>(
  options: WithProjectDBEngineOptions,
  fn: (engine: DBEngine) => Promise<T>,
): Promise<T> {
  const { db, querySettings } = options;
  // Ends the ledger's reads when the engine is done.
  const lifetime = new AbortController();
  try {
    const engine = await db
      .openEngine({
        querySettings,
        ledger: (connection, database) =>
          projectResourceLedger(db.project, connection, database, lifetime.signal),
      })
      .catch((error: unknown) => {
        if (isMissingEnvError(error) || FileStoreAuthError.is(error)) {
          throw new ProjectDBUnavailableError(error.message, { cause: error });
        }
        throw error;
      });
    return await fn(engine);
  } finally {
    lifetime.abort();
  }
}

/**
 * Reads the ledger from the project directory with `fs: local` and from the
 * file store with `fs: remote`. Opens the remote file store on first read.
 * Returns an empty ledger when the project has no file store.
 */
function projectResourceLedger(
  project: Project,
  connection: ClickHouseConnection,
  database: string,
  signal: AbortSignal,
): ResourceLedgerReader {
  const config = worktreeScopedConfig(project);
  if (!config.fs) {
    return NO_RESOURCE_LEDGER;
  }
  if (fromExternalVariant(config.fs).type === 'local') {
    return fileResourceLedger({
      layers: resourceLedgerLayers(new HostWorkingDirectory({ cwd: project.dir })),
      database,
      signal,
    });
  }
  let opened: Promise<ResourceLedgerReader> | null = null;
  const open = async () => {
    const fileStore = await connection
      .storage(deriveDeploymentName(config, project.worktreeName))
      .fileStore({
        areas: resolveFileStoreAreas(config.workflows),
      });
    return fileResourceLedger({
      layers: resourceLedgerLayers(new FileStoreWorkingDirectory({ fileStore })),
      database,
      signal,
    });
  };
  return {
    read: async (tables, readSignal) => (await (opened ??= open())).read(tables, readSignal),
  };
}
