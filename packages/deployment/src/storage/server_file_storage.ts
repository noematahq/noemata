import type { ClickHouseFileStoreClient } from '@noemata/clickhouse/fs/create_clickhouse_file_store_client.ts';
import type { DeploymentHistory } from '@noemata/cwd/deployment/history';
import type { DeploymentRevisionSelector } from '@noemata/cwd/deployment/revision';
import type { FileStoreClient } from '@noemata/cwd/file_store';
import type { DraftFileLayer, FileLayer, FileScope } from '@noemata/cwd/file_layer';
import type { AreaFileLayer } from '@noemata/cwd/file_store/area_layers';
import { DeploymentLayer } from '@noemata/cwd/file_layer/deployment';
import { DraftLayer } from '@noemata/cwd/file_layer/draft';
import { localOnly } from '@noemata/cwd/file_layer/local_only';
import type { FileStoreArea } from '@noemata/cwd/file_store/areas';
import { DiskLayer } from '@noemata/cwd/host/disk_layer';
import { pruneExpiredAreaFiles } from '@noemata/cwd/host/prune_expired_area_files';
import { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import type { FileContentCache } from '@noemata/cwd/layered/content_cache';
import { draftsOnDisk, type FSConfig } from '@noemata/app-config/config/app/fs_config.ts';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { ensureError } from '@noemata/std/error.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { WatcherPool } from '../watchers/watcher_pool.ts';
import {
  openDeployment,
  openServableDeployment,
  type ServableDeployment,
} from './open_deployment.ts';

interface OpenWorkingDirectoryOptions {
  scope: FileScope;
  /** `null` where the process serves several identities, because cached contents bypass the store's access checks. */
  contents: FileContentCache | null;
  onRefreshError: (error: Error) => void;
  /**
   * The part of the identity's draft over the published revision: `all` for a
   * reader, `local` for a scheduler that runs local workflows, and `none` for
   * one that runs only shared workflows.
   */
  draft: 'all' | 'local' | 'none';
}

/** A working directory that was listed once, with its teardown. */
export interface OpenWorkingDirectory {
  directory: LayeredWorkingDirectory;
  /** The deployment revision the directory listed last. */
  revision(): string;
  close(): Promise<void>;
}

/**
 * The files of one deployment as one identity reads them: the identity's
 * draft over the published revision. This module builds the draft layer from
 * `config.fs`. The draft is on disk with `fs.local` and with `fs.remote` when
 * `disk` is set, and in the file store with `fs.remote` otherwise. The users
 * of this module do not build layers themselves.
 */
export interface ServerFileStorage extends ServableDeployment {
  /**
   * Opens a working directory over the draft and the deployment and lists it
   * once. Rejects while the files cannot be listed, and with
   * `DeploymentNotInitializedError` while the deployment has no revision.
   */
  openWorkingDirectory(options: OpenWorkingDirectoryOptions): Promise<OpenWorkingDirectory>;
  /** Periodic work the storage cannot do by itself, or `null`. Disk has no TTL engine, so area files are pruned here. */
  readonly housekeeping: ((signal: AbortSignal) => Promise<void>) | null;
  dispose(): void;
}

export async function createServerFileStorage(options: {
  fs: FSConfig;
  /** Name of the deployment served by this storage. */
  deployment: string;
  /**
   * The project directory the server runs for. It is the draft with `local`,
   * and with `remote` when `disk` is set.
   */
  projectDir: string;
  areas: readonly FileStoreArea[];
  /** Holds the head of the deployment and the values of the other atomic areas. */
  coordinator: Coordinator;
  /** The identity whose draft the working directories read. */
  username: string;
  /** Opens the file store as the identity that reads the files. Called unless `fs` is `local`. */
  openFileStore: (options: {
    areas: readonly FileStoreArea[];
  }) => Promise<ClickHouseFileStoreClient>;
  watcherPool: WatcherPool;
  logger: Logger;
  /** The lifetime of the storage; ends the reads of the history. */
  signal: AbortSignal;
}): Promise<ServerFileStorage> {
  const { projectDir, areas, coordinator, openFileStore, watcherPool, logger, signal } = options;
  const fs = fromExternalVariant(options.fs);
  const deployment = await openServableDeployment(options.fs, {
    deployment: options.deployment,
    projectDir,
    areas,
    coordinator,
    openFileStore,
    signal,
  });
  const { history } = deployment;
  const openDraft = !draftsOnDisk(options.fs)
    ? async (): Promise<{ draft: DraftFileLayer; release: () => void }> => ({
        draft: new DraftLayer({ fileStore: deployment.fileStore!, username: options.username }),
        release: () => {},
      })
    : async (lifetime: AbortSignal): Promise<{ draft: DraftFileLayer; release: () => void }> => {
        const acquired = await acquireWatcher(watcherPool, projectDir, logger);
        return {
          draft: new DiskLayer({
            cwd: projectDir,
            changes: acquired?.source ?? null,
            ignore: () => false,
            signal: lifetime,
          }),
          release: () => acquired?.release(),
        };
      };
  return {
    ...deployment,
    openWorkingDirectory: async (open) => {
      const lifetime = new AbortController();
      if (open.draft === 'none') {
        return openLayers(open, lifetime, () => {}, [
          new DeploymentLayer({ history, revision: 'latest' }),
        ]);
      }
      const { draft, release } = await openDraft(lifetime.signal);
      return openLayers(
        open,
        lifetime,
        release,
        readerLayers(open.draft, draft, history, 'latest').layers,
      );
    },
    housekeeping:
      fs.type === 'local'
        ? async () => {
            await pruneExpiredAreaFiles({ root: projectDir, areas });
          }
        : null,
    dispose: () => {},
  };
}

/**
 * The layers one API request reads, and the draft and deployment history that
 * a publication from the request uses.
 */
export interface APIRequestFileLayers {
  /** The layers, highest precedence first: the draft, then the deployment at the requested revision. */
  layers: readonly FileLayer[];
  /** The draft of the requesting identity. It is the first of `layers`. */
  draft: DraftFileLayer;
  /**
   * The id of the revision the deployment layer serves: the requested
   * revision, or for `latest` the served revision of the instance, which is
   * the revision a disk draft is materialized at and the head otherwise.
   * `null` for a deployment without a revision.
   */
  served: (signal: AbortSignal) => Promise<string | null>;
  history: DeploymentHistory;
  /** Deployment area layers opened with the requesting user's access. */
  areaLayers: readonly AreaFileLayer[];
}

interface APIRequestFileLayerRequest {
  /** The revision the deployment layer serves: `latest` for the head, or a revision the browser pinned. */
  revision: DeploymentRevisionSelector;
  /** Name of the deployment read by this request. */
  deployment: string;
  areas: readonly FileStoreArea[];
  username: string;
  coordinator: Coordinator;
  openFileStore: () => Promise<FileStoreClient>;
  /** Ends with the request; the deployment history of the request reads under it. */
  signal: AbortSignal;
}

export interface APIRequestFileLayerFactory {
  /**
   * The layers an API request of one identity reads: the identity's draft
   * over the deployment. `openFileStore` opens the file store as that
   * identity and is called unless `fs` is `local`.
   */
  layersFor(fs: FSConfig, request: APIRequestFileLayerRequest): Promise<APIRequestFileLayers>;
  /**
   * The draft on disk that every request shares when the drafts are on disk.
   * `DiskUpdates` writes new revisions to it, and the agent panel lists every
   * file of the checkout through it.
   */
  diskDraft(): Promise<DiskLayer>;
}

/**
 * Builds the layers the API's working-directory routes read. One `DiskLayer`
 * serves the project directory for the lifetime of `signal`. Its hash cache
 * and its watcher subscription make a listing cheap, and the project
 * directory has one user. File-store layers have no state and are built per
 * request, so reads run as the requesting user.
 */
export function createAPIRequestFileLayers(options: {
  /**
   * The project directory the server runs for. It is the draft with `local`,
   * and with `remote` when `disk` is set.
   */
  projectDir: string;
  watcherPool: WatcherPool;
  logger: Logger;
  signal: AbortSignal;
}): APIRequestFileLayerFactory {
  const { projectDir, watcherPool, logger, signal } = options;
  let disk: Promise<DiskLayer> | null = null;
  const openDisk = async (): Promise<DiskLayer> => {
    const acquired = await acquireWatcher(watcherPool, projectDir, logger);
    if (acquired !== null) {
      signal.addEventListener('abort', () => acquired.release(), { once: true });
    }
    return new DiskLayer({
      cwd: projectDir,
      changes: acquired?.source ?? null,
      ignore: () => false,
      signal,
    });
  };
  return {
    diskDraft: () => (disk ??= openDisk()),
    layersFor: async (config, request) => {
      const deployment = await openDeployment(config, {
        deployment: request.deployment,
        projectDir,
        areas: request.areas,
        coordinator: request.coordinator,
        openFileStore: request.openFileStore,
        signal: request.signal,
      });
      const draft: DraftFileLayer = draftsOnDisk(config)
        ? await (disk ??= openDisk())
        : new DraftLayer({ fileStore: deployment.fileStore!, username: request.username });
      const reader = readerLayers('all', draft, deployment.history, request.revision);
      return {
        layers: reader.layers,
        draft,
        served: (signal) => reader.deployment.revisionID(signal),
        history: deployment.history,
        areaLayers: deployment.areaLayers,
      };
    },
  };
}

/**
 * Returns the draft layered over the revision that `revision` selects. For a
 * materialized draft, `latest` selects the revision the draft is materialized
 * at, so a reader sees the files the checkout has. With `draft: 'local'`,
 * only the draft's local files are layered over the revision, as a scheduler
 * that runs local workflows reads them.
 */
function readerLayers(
  draft: 'all' | 'local',
  draftLayer: DraftFileLayer,
  history: DeploymentHistory,
  revision: DeploymentRevisionSelector,
): { layers: FileLayer[]; deployment: DeploymentLayer } {
  const deployment = new DeploymentLayer({
    history,
    revision: revision === 'latest' && draftLayer.materialized ? { tracked: draftLayer } : revision,
  });
  return {
    layers: [draft === 'local' ? localOnly(draftLayer) : draftLayer, deployment],
    deployment,
  };
}

async function acquireWatcher(watcherPool: WatcherPool, root: string, logger: Logger) {
  // Without a watcher (an inotify limit) the layer lists the disk on every
  // refresh and hashes only files whose modification time or size changed.
  return watcherPool.acquire(root).catch((error: unknown) => {
    logger.warn(
      ensureError(error),
      'Workspace watcher unavailable; the disk is listed on every refresh instead',
    );
    return null;
  });
}

async function openLayers(
  options: OpenWorkingDirectoryOptions,
  lifetime: AbortController,
  release: () => void,
  layers: readonly FileLayer[],
): Promise<OpenWorkingDirectory> {
  const close = async () => {
    lifetime.abort();
    release();
  };
  try {
    const directory = new LayeredWorkingDirectory({
      layers,
      scope: options.scope,
      contents: options.contents,
      onRefreshError: options.onRefreshError,
      signal: lifetime.signal,
    });
    await directory.refresh(lifetime.signal);
    const deployment = layers.find((layer) => layer instanceof DeploymentLayer);
    if (deployment === undefined) {
      throw new Error('A working directory over a deployment has a deployment layer');
    }
    // The first listing succeeded, so the deployment layer has a token from here on.
    return { directory, revision: () => directory.listingToken(deployment.id)!, close };
  } catch (error) {
    await close();
    throw error;
  }
}
