import { useEffect, useMemo, useRef, useState } from 'react';
import { LuLayoutDashboard } from 'react-icons/lu';
import type { FileScope } from '@noemata/cwd/file_layer';
import { MemoryLayer } from '@noemata/cwd/file_layer/memory';
import { isTombstone } from '@noemata/cwd/file_layer/tree';
import type { File } from '@noemata/cwd/file_system';
import { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import { ensureError } from '@noemata/std/error.ts';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import { frameStoreOver } from '@noemata/frames/shared/store/open_layered_frame_store.ts';
import { FRAME_STORE_SCOPE } from '@noemata/frames/shared/store/frame_store_scope.ts';
import { FrameCatalog } from '@noemata/frames/shared/store/frame_catalog.ts';
import { createFrameTitleRenderer } from '@noemata/frames/shared/document/render_frame_title.ts';
import { HTTPFileLayer, HTTPWritableFileLayer } from '@noemata/cwd-api-client/http_file_layer.ts';
import { RevisionPin } from '@noemata/cwd-api-client/revision_pin.ts';
import { useClient } from '../client/use_client.ts';
import { useDBEngine } from '../db/use_db_engine.ts';
import { useLogger } from '../logger/use_logger.ts';
import { useCommandContext } from '../components/command/use_command_context.ts';
import { createFrameSearchProvider } from '../components/frame_command_search/create_frame_search_provider.tsx';
import { useAuthBootstrap } from '../bootstrap/use_auth_bootstrap.ts';
import { isWorkspaceWritable } from '../bootstrap/workspace_writable.ts';
import { createPublicationAPI } from '../commands/publication_api.ts';
import { IconSourceGlyph } from '../components/icon_source/icon_source_glyph.tsx';
import { HTTPChangeSource } from './http_change_source.ts';
import { httpCredentialClient } from './http_credential_client.ts';
import { httpCatalogPlanner } from './http_catalog_planner.ts';
import { followHead } from './follow_head.ts';
import { pollWorkspace } from './poll_workspace.ts';
import { PageRenderHostProvider } from './page_render_host_provider.tsx';
import { useDisposalAfterUnmount } from './use_disposal_after_unmount.ts';
import { WorkspaceChanges } from './workspace_changes.ts';
import { WorkspaceContext } from './workspace_context.ts';
import type { WorkspaceContextValue, WorkspaceInjection } from './workspace_types.ts';
import { IndexedDBContentCache } from './indexed_db_content_cache.ts';
import { createEditorWorkingDirectory } from './editor_working_directory.ts';

/** The files a frame store reads, and the user's local files, which hold the side-panel notebooks. */
const BROWSER_FILE_SCOPE: FileScope = {
  patterns: [...FRAME_STORE_SCOPE.patterns, '.local/**'],
  exclude: FRAME_STORE_SCOPE.exclude,
};

const NO_FILES: readonly File[] = [];

function disposeFrameStore(store: FrameStore): void {
  store.dispose();
}

/** The outcome of the working directory's first listing. */
type FirstListing = { listed: {} } | { failed: { error: Error } };

/**
 * Provides the working directory, a shared {@link FrameStore}, and the editors'
 * file access to the component tree, and makes the workspace's frames
 * searchable from the command palette. The children render once the working
 * directory's first listing has finished, so the store is built on a listed
 * tree. The provider waits with component state. Suspending would delay the
 * first render by about half a second, because React throttles the reveal of
 * a suspended boundary together with the boundaries below it. A failed
 * listing is thrown to the route's error component.
 *
 * The working directory composes one {@link HTTPFileLayer} per server layer,
 * as the auth context lists them. Contents are cached in IndexedDB by path and
 * hash. The server resolves the layers per authenticated user. The server's
 * change stream reports the changes of the layers that the server watches.
 * For layers with `poll` set, the working directory also lists again on the
 * schedule of {@link pollWorkspace}. Requests read the deployment at the
 * revision in a {@link RevisionPin}. The pin starts at the head in the auth
 * context. Each poll moves it to the head that {@link followHead} reads, and
 * {@link WorkspaceChanges} moves it to the head of each change event before
 * the layers list again. The DB engine reads its table facts again at
 * each revision the pin moves to.
 *
 * A {@link FrameCatalog} over the frame store and DB engine backs a
 * command-search provider, registered for the lifetime of the workspace. A
 * `PageRenderHost` over the frame store and the DB engine resolves the routes
 * of every render surface below the provider (`usePageRenderHost`). Must be
 * rendered inside `ClientProvider`, `DBEngineProvider`, `CommandProvider`, and
 * `BrowserCommandRegistryProvider`.
 */
export function WorkspaceProvider({
  injection,
  children,
}: {
  /** Files and overlays to add in memory, or `null` to use the served workspace. */
  injection: WorkspaceInjection | null;
  children: React.ReactNode;
}) {
  const {
    file_cache: { scope: fileCacheScope },
    file_layers: fileLayers,
  } = useAuthBootstrap();
  const client = useClient();
  const logger = useLogger();
  const engine = useDBEngine();

  // Whether a server layer reads the deployment at a pinned revision.
  const pins = fileLayers.some((layer) => layer.revision !== null);
  // List the working directory again when the injected files change.
  const injectedFiles = injection?.files ?? NO_FILES;
  const resources = useMemo(() => {
    const controller = new AbortController();
    let factory: IDBFactory | null = null;
    try {
      factory = globalThis.indexedDB ?? null;
    } catch {
      /* Storage can be prohibited. */
    }
    const contents = new IndexedDBContentCache({
      scope: fileCacheScope,
      signal: controller.signal,
      maxBytes: 64 * 1024 * 1024,
      maxEntryBytes: 4 * 1024 * 1024,
      factory,
    });
    // The pin is set to the head in the auth context before the first listing.
    // The deployment layer then reads its tree from the cache when this
    // browser listed that revision before. The engine reads its table facts
    // again at each revision the pin moves to.
    const pin = new RevisionPin((revision) => engine.setRevision(revision));
    for (const { revision } of fileLayers) {
      if (revision !== null) {
        pin.move(revision);
      }
    }
    // The change source is the server's event stream
    // (`/internal/working_directory/changes`). The stream opens when the
    // working directory watches its layers, which it does when it is built,
    // and closes when the last subscriber unsubscribes.
    const changes = new WorkspaceChanges({
      source: new HTTPChangeSource({
        connect: async (signal) =>
          (await client.get('/internal/working_directory/changes', { signal })).data,
        onError: (error) => logger.debug(error, 'The change stream failed, reconnecting'),
      }),
      client,
      pin: pins ? pin : null,
      onError: (error) => logger.debug(error, 'The deployment head could not be read'),
      signal: controller.signal,
    });
    const served = fileLayers.map((layer) => {
      const options = {
        client,
        id: layer.id,
        serves: layer.serves,
        changes: (listener: () => void) => changes.subscribe(listener),
        pin,
        pinnable: layer.revision !== null,
        trees: contents,
      };
      return layer.writes === null
        ? new HTTPFileLayer(options)
        : new HTTPWritableFileLayer({ ...options, writes: layer.writes });
    });
    const layers =
      injectedFiles.length === 0
        ? served
        : [new MemoryLayer({ id: 'injected', files: injectedFiles }), ...served];
    const directory = new LayeredWorkingDirectory({
      layers,
      scope: BROWSER_FILE_SCOPE,
      contents,
      onRefreshError: (error) => logger.warn(error, 'Working directory refresh failed'),
      signal: controller.signal,
    });
    const deployment = fileLayers.find((layer) => layer.revision !== null);
    const listRevision =
      deployment === undefined
        ? null
        : async (revision: string, signal: AbortSignal): Promise<string[]> => {
            // A pin of its own keeps the listing from moving the workspace's pin.
            const own = new RevisionPin(() => {});
            own.move(revision);
            const layer = new HTTPFileLayer({
              client,
              id: deployment.id,
              serves: deployment.serves,
              changes: () => () => {},
              pin: own,
              pinnable: true,
              trees: contents,
            });
            const listing = await layer.list(deployment.serves, null, signal);
            if (listing === 'unchanged') {
              throw new Error(`The listing of revision ${revision} came back unchanged`);
            }
            return [...listing.tree.entries.values()].flatMap((entry) =>
              isTombstone(entry) ? [] : [entry.path],
            );
          };
    const ready: Promise<FirstListing> = directory.refresh(controller.signal).then(
      () => ({ listed: {} }),
      (error: unknown) => ({ failed: { error: ensureError(error) } }),
    );
    return { directory, controller, contents, ready, pin, listRevision };
  }, [client, engine, fileCacheScope, fileLayers, injectedFiles, logger, pins]);
  const active = useRef<WorkspaceResources | null>(null);
  useEffect(() => {
    active.current = resources;
    return () => {
      active.current = null;
      // Effect replay remounts synchronously; real unmounts release pending cache reads.
      queueMicrotask(() => {
        if (active.current !== resources) {
          resources.controller.abort();
          resources.contents.dispose();
        }
      });
    };
  }, [resources]);

  const polls = fileLayers.some((layer) => layer.poll);
  useEffect(() => {
    if (!polls) {
      return;
    }
    const controller = new AbortController();
    const { directory, pin } = resources;
    pollWorkspace({
      poll: async (signal) => {
        if (pins) {
          await followHead({ client, pin, signal });
        }
        await directory.refresh(signal);
      },
      page: { window, document },
      onError: (error) => logger.debug(error, 'Working directory poll failed'),
      signal: controller.signal,
    });
    return () => controller.abort();
  }, [resources, polls, pins, client, logger]);

  const [first, setFirst] = useState<{
    resources: WorkspaceResources;
    listing: FirstListing;
  } | null>(null);
  useEffect(() => {
    let current = true;
    resources.ready.then((listing) => {
      if (current) {
        setFirst({ resources, listing });
      }
    });
    return () => {
      current = false;
    };
  }, [resources]);

  if (first === null || first.resources !== resources) {
    return null;
  }
  if ('failed' in first.listing) {
    throw first.listing.failed.error;
  }
  return (
    <ListedWorkspace resources={resources} injection={injection}>
      {children}
    </ListedWorkspace>
  );
}

interface WorkspaceResources {
  directory: LayeredWorkingDirectory;
  controller: AbortController;
  contents: IndexedDBContentCache;
  ready: Promise<FirstListing>;
  pin: RevisionPin;
  listRevision: WorkspaceContextValue['listRevision'];
}

/** Provides the context over a working directory that has listed. */
function ListedWorkspace({
  resources,
  injection,
  children,
}: {
  resources: WorkspaceResources;
  injection: WorkspaceInjection | null;
  children: React.ReactNode;
}) {
  const engine = useDBEngine();
  const client = useClient();
  const bootstrap = useAuthBootstrap();
  const { registerSearchProvider } = useCommandContext();
  const { directory } = resources;
  const workingDirectory = useMemo(
    () => createEditorWorkingDirectory(directory, resources.controller.signal),
    [directory, resources],
  );

  // The store follows every refresh of the working directory through its
  // selection, so an edited frame hot-reloads in place.
  // Each injection builds a new store, including when only its identity
  // changes. The render route uses the new store identity to restart rendering.
  // The server reads credential status and plans workflow changes for the
  // workspace store. A read-only workspace has no draft to plan.
  const writable = isWorkspaceWritable(bootstrap);
  const credentials = useMemo(() => httpCredentialClient(client), [client]);
  const dialect = engine.viewDialect;
  const frameStore = useMemo(
    () =>
      frameStoreOver(directory, {
        dialect,
        overlays: { injected: injection?.overlays },
        credentials,
        planner: writable ? httpCatalogPlanner(createPublicationAPI(client)) : null,
      }),
    [directory, dialect, injection, client, credentials, writable],
  );
  // The disposal ends the store's reads and its subscription. It runs after
  // the disposal of the node hosts that the providers below created.
  useDisposalAfterUnmount(frameStore, disposeFrameStore, 'frame_store');

  const frameCatalog = useMemo(() => new FrameCatalog(frameStore, engine), [frameStore, engine]);
  // The cleanup runs before the deferred disposal of the store. A disposed
  // catalog builds its lookups again, so effect replay leaves it usable.
  useEffect(() => () => frameCatalog[Symbol.dispose](), [frameCatalog]);

  const frameTitles = useMemo(() => createFrameTitleRenderer(), []);

  const { pin, listRevision } = resources;
  const contextValue: WorkspaceContextValue = useMemo(
    () => ({
      credentials,
      workingDirectory,
      directory,
      frameStore,
      revision: () => pin.selector(),
      listRevision,
      frameCatalog,
      frameTitles,
    }),
    [
      credentials,
      workingDirectory,
      directory,
      frameStore,
      pin,
      listRevision,
      frameCatalog,
      frameTitles,
    ],
  );

  // Search renders icons when results arrive, so it reads the context then
  // and stays registered while the context value changes.
  const contextRef = useRef(contextValue);
  useEffect(() => {
    contextRef.current = contextValue;
  }, [contextValue]);
  useEffect(
    () =>
      registerSearchProvider(
        createFrameSearchProvider(frameCatalog, frameTitles, (icon) => (
          <WorkspaceContext.Provider value={contextRef.current}>
            <IconSourceGlyph icon={icon} fallback={<LuLayoutDashboard />} />
          </WorkspaceContext.Provider>
        )),
      ),
    [frameCatalog, frameTitles, registerSearchProvider],
  );

  return (
    <WorkspaceContext.Provider value={contextValue}>
      <PageRenderHostProvider>{children}</PageRenderHostProvider>
    </WorkspaceContext.Provider>
  );
}
