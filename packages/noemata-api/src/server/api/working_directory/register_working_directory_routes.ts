import {
  GetChangesSpec,
  PostLayerListSpec,
  PostLayerReadSpec,
  PostMutateSpec,
} from '@noemata/specs/api/working_directory/working_directory_specs.ts';
import { draftsOnDisk } from '@noemata/app-config/config/app/fs_config.ts';
import type { DeploymentRevisionSelector } from '@noemata/cwd/deployment/revision';
import { isWatchable } from '@noemata/cwd/file_layer';
import { resolveFileStoreAreas } from '@noemata/cwd/file_store/areas';
import type { DiskUpdates } from '@noemata/deployment/storage/disk_updates.ts';
import { coordinatorOf } from '@noemata/deployment/storage/coordinator_of.ts';
import type {
  APIRequestFileLayerFactory,
  APIRequestFileLayers,
} from '@noemata/deployment/storage/server_file_storage.ts';
import type { WatcherPool } from '@noemata/deployment/watchers/watcher_pool.ts';
import type { AuthenticatedAPI, AuthenticatedAPIContext } from '../auth/auth_context.ts';
import type { APIContext } from '../context/api_context.ts';
import { changeStreamSources, createChangeEventStream } from './change_event_stream.ts';
import { mapWorkingDirectoryError } from './map_working_directory_error.ts';
import { listLayer, mutatedPaths, mutateLayers, readLayer } from './file_layer_routes.ts';
import type { WorkspaceAnnouncements } from './workspace_announcements.ts';

type WorkingDirectoryContext = APIContext & AuthenticatedAPIContext;

/**
 * Wraps a working-directory call so any file-system error is converted
 * into the HTTP error class the framework knows how to surface (e.g.
 * `FileNotFoundError` → 404).
 */
async function run<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw mapWorkingDirectoryError(error);
  }
}

/**
 * Returns the file layers of the requesting user's working directory, with
 * the deployment layer at `revision`.
 */
export async function apiRequestFileLayers(
  fileLayers: APIRequestFileLayerFactory,
  context: WorkingDirectoryContext,
  revision: DeploymentRevisionSelector,
  signal: AbortSignal,
): Promise<APIRequestFileLayers> {
  return fileLayers.layersFor(context.config.fs, {
    revision,
    deployment: context.config.deployment.name,
    areas: resolveFileStoreAreas(context.config.workflows),
    username: context.user.username,
    coordinator: await coordinatorOf(context.client.asCurrentUser),
    openFileStore: () =>
      context.client.asCurrentUser.storage(context.config.deployment.name).fileStore(),
    signal,
  });
}

export function registerWorkingDirectoryRoutes(
  api: AuthenticatedAPI,
  deps: {
    watcherPool: WatcherPool;
    fileLayers: APIRequestFileLayerFactory;
    announcements: WorkspaceAnnouncements;
    /**
     * The disk updates of the server, or `null` when the drafts are in the
     * file store. Each request to these routes is reported to them as activity.
     */
    diskUpdates: DiskUpdates | null;
    /** Ends with the server. */
    lifetime: AbortSignal;
    /** Aborts when the server starts to close. */
    closing: AbortSignal;
  },
) {
  const { watcherPool, fileLayers, announcements, diskUpdates, lifetime, closing } = deps;
  // The file layers of the requesting user's working directory. The browser
  // composes them into its own `LayeredWorkingDirectory`; conditions of a
  // mutation are checked here, next to the write. `signal` ends the reads of
  // the deployment's history.
  const layersOf = (
    request: { context: WorkingDirectoryContext },
    revision: DeploymentRevisionSelector,
    signal: AbortSignal,
  ) => {
    diskUpdates?.active();
    return apiRequestFileLayers(fileLayers, request.context, revision, signal);
  };

  api.post(
    '/internal/working_directory/layers/list',
    { spec: PostLayerListSpec },
    async (request, response) =>
      response
        .reply(200)
        .json(
          await run(async () =>
            listLayer(
              await layersOf(request, request.params.body.revision, request.context.signal),
              request.params.body,
              request.context.signal,
            ),
          ),
        ),
  );

  api.post(
    '/internal/working_directory/layers/read',
    { spec: PostLayerReadSpec },
    async (request, response) =>
      response
        .reply(200)
        .json(
          await run(async () =>
            readLayer(
              await layersOf(request, request.params.body.revision, request.context.signal),
              request.params.body,
              request.context.signal,
            ),
          ),
        ),
  );

  // The mutation is aborted only when the server stops. A client that
  // disconnects after sending a write must not leave the batch half applied.
  // This route announces a write to a draft in the file store to the user's
  // other change streams. The disk watcher reports a write to a disk draft.
  api.post(
    '/internal/working_directory/mutate',
    { spec: PostMutateSpec },
    async (request, response) => {
      const layers = await run(() => layersOf(request, request.params.body.revision, lifetime));
      const result = await run(() => mutateLayers(layers, request.params.body, lifetime));
      if (!isWatchable(layers.draft)) {
        announcements.announce(mutatedPaths(request.params.body, result), {
          user: request.context.user.username,
        });
      }
      return response.reply(200).json(result);
    },
  );

  // A long-lived SSE feed of the changes this server observes, for frame HMR.
  // The browser polls for the changes that other processes make. A draft in
  // the file store is read over the deployment at a pinned revision, and the
  // `ready` event contains the head that the browser then pins.
  api.get(
    '/internal/working_directory/changes',
    { spec: GetChangesSpec },
    async (request, response) => {
      const { config, user, projectDir } = request.context;
      const onDisk = draftsOnDisk(config.fs);
      const sources = changeStreamSources({
        disk: onDisk ? projectDir : null,
        watcherPool,
        announcements: announcements.sourceFor(user.username),
      });
      const head = async (signal: AbortSignal) =>
        (await apiRequestFileLayers(fileLayers, request.context, 'latest', signal)).served(signal);
      return response.reply(200).eventStream(
        createChangeEventStream(AbortSignal.any([request.context.signal, closing]), {
          sources,
          head,
        }),
      );
    },
  );
}
