import type { ClickHouseFileStoreClient } from '@noemata/clickhouse/fs/create_clickhouse_file_store_client.ts';
import type { FileStoreSchemaStatus } from '@noemata/clickhouse/fs/file_store_schema_upgrade.ts';
import { DeploymentHistory } from '@noemata/cwd/deployment/history';
import { FileStoreRevisionTrees } from '@noemata/cwd/deployment/file_store_revision_trees';
import { FileStoreWorkingDirectory, type FileStoreClient } from '@noemata/cwd/file_store';
import { createAreaLayers, type AreaFileLayer } from '@noemata/cwd/file_store/area_layers';
import type { FileStoreArea } from '@noemata/cwd/file_store/areas';
import { DiskRevisionTrees } from '@noemata/cwd/host/disk_revision_trees';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import type { FSConfig } from '@noemata/app-config/config/app/fs_config.ts';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';

/** Where a disk deployment keeps its revision trees and blobs, next to the head and revision files. */
export const DISK_REVISION_TREES_DIR = '.shared/deployment';

/** The deployment of one `fs` config: where its head, revision files, trees, and area files are. */
export interface Deployment<T extends FileStoreClient> {
  /** The head and revision files of the deployment, read through the area layers. */
  history: DeploymentHistory;
  /**
   * The layers that serve the file-store areas of the same storage: the
   * atomic areas as coordinator values, the eventual areas as files. A
   * working directory over them reads and writes the area files.
   */
  areaLayers: readonly AreaFileLayer[];
  /** The file store the deployment is in; `null` for a disk deployment. */
  fileStore: T | null;
}

/** A deployment opened by the server itself, whose file store exposes the schema the server checks at boot. */
export interface ServableDeployment extends Deployment<ClickHouseFileStoreClient> {
  /** Reads the schema marker of the file store, or `null` where storage has no schema. The server applies no DDL. */
  schemaStatus: ((signal: AbortSignal) => Promise<FileStoreSchemaStatus>) | null;
}

export interface OpenDeploymentOptions<T extends FileStoreClient> {
  /** Deployment name recorded by each revision it serves. */
  deployment: string;
  /** The project directory the server runs for. A `local` deployment is stored in it. */
  projectDir: string;
  areas: readonly FileStoreArea[];
  /** Holds the head of the deployment and the values of the other atomic areas. */
  coordinator: Coordinator;
  /** Opens the file store as the identity that reads the deployment. Called unless `fs` is `local`. */
  openFileStore: (options: { areas: readonly FileStoreArea[] }) => Promise<T>;
  /** The lifetime of the deployment; ends the reads of the history. */
  signal: AbortSignal;
}

/**
 * Opens the deployment of one `fs` config without a draft. With `local`, the
 * deployment is stored on disk under the project directory. With `remote`, it
 * is stored in the file store.
 */
export async function openDeployment<T extends FileStoreClient>(
  config: FSConfig,
  options: OpenDeploymentOptions<T>,
): Promise<Deployment<T>> {
  const { projectDir, areas, coordinator, signal } = options;
  const fs = fromExternalVariant(config);
  if (fs.type === 'local') {
    const areaLayers = createAreaLayers({
      coordinator,
      files: new HostWorkingDirectory({ cwd: projectDir }),
      areas,
    });
    return {
      history: new DeploymentHistory({
        deployment: options.deployment,
        reads: 'serving',
        layers: areaLayers,
        trees: new DiskRevisionTrees({ directory: `${projectDir}/${DISK_REVISION_TREES_DIR}` }),
        signal,
      }),
      areaLayers,
      fileStore: null,
    };
  }
  const fileStore = await options.openFileStore({ areas });
  const areaLayers = createAreaLayers({
    coordinator,
    files: new FileStoreWorkingDirectory({ fileStore }),
    areas,
  });
  return {
    history: new DeploymentHistory({
      deployment: options.deployment,
      reads: 'serving',
      layers: areaLayers,
      trees: new FileStoreRevisionTrees({ fileStore }),
      signal,
    }),
    areaLayers,
    fileStore,
  };
}

/** Opens a deployment as the server's own identity, with the schema status the startup check reads. */
export async function openServableDeployment(
  config: FSConfig,
  options: OpenDeploymentOptions<ClickHouseFileStoreClient>,
): Promise<ServableDeployment> {
  const deployment = await openDeployment(config, options);
  return { ...deployment, schemaStatus: fileStoreSchemaStatus(deployment.fileStore) };
}

/**
 * Returns the reader of the schema marker of `fileStore`, or `null` for a
 * disk deployment, which has no schema.
 */
export function fileStoreSchemaStatus(
  fileStore: ClickHouseFileStoreClient | null,
): ServableDeployment['schemaStatus'] {
  if (fileStore === null) {
    return null;
  }
  return async (signal: AbortSignal) => {
    const { readFileStoreSchemaStatus } =
      await import('@noemata/clickhouse/fs/file_store_schema_upgrade.ts');
    return readFileStoreSchemaStatus(
      new FileStoreWorkingDirectory({ fileStore }),
      fileStore.schemaTarget,
      signal,
    );
  };
}
