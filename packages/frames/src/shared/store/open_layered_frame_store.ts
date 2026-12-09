import type { FileLayer } from '@noemata/cwd/file_layer';
import { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import type { FileContentCache } from '@noemata/cwd/layered/content_cache';
import { FrameStore, type FrameStoreOptions } from './frame_store.ts';
import { FRAME_STORE_SCOPE } from './frame_store_scope.ts';

/** A frame store and its working directory. Commands write files through the directory. */
export interface FrameWorkspace {
  store: FrameStore;
  directory: LayeredWorkingDirectory;
}

/**
 * Returns a frame store over the frame-store files in `directory`. The store
 * sees the files from each directory refresh.
 */
export function frameStoreOver(
  directory: Pick<LayeredWorkingDirectory, 'select'>,
  options: FrameStoreOptions,
): FrameStore {
  return new FrameStore(directory.select(FRAME_STORE_SCOPE), options);
}

/**
 * Lists the frame-store files in `layers` once and returns their working
 * directory. The first layer containing a path takes precedence. The directory
 * doesn't watch or refresh the layers. `contents` is a cache the directory
 * shares with other directories of the same caller, or `null` when the caller
 * reads through this directory alone.
 */
export async function listFrameStoreFiles(
  layers: readonly FileLayer[],
  contents: FileContentCache | null,
  signal: AbortSignal,
): Promise<LayeredWorkingDirectory> {
  const directory = new LayeredWorkingDirectory({
    layers,
    scope: FRAME_STORE_SCOPE,
    contents,
    watch: false,
    onRefreshError: () => {},
    signal,
  });
  await directory.refresh(signal);
  return directory;
}

/**
 * Lists `layers` once and returns a frame store over their frame-store files
 * with the working directory it reads. The first layer containing a path takes
 * precedence. Use this function while the files stay fixed; refresh a
 * `LayeredWorkingDirectory` and use {@link frameStoreOver} when the files can
 * change. See {@link listFrameStoreFiles} for `contents`.
 */
export async function openFrameWorkspace(
  layers: readonly FileLayer[],
  options: FrameStoreOptions,
  contents: FileContentCache | null,
  signal: AbortSignal,
): Promise<FrameWorkspace> {
  const directory = await listFrameStoreFiles(layers, contents, signal);
  return { store: frameStoreOver(directory, options), directory };
}

/** The store of {@link openFrameWorkspace}, for callers that only read. */
export async function openLayeredFrameStore(
  layers: readonly FileLayer[],
  options: FrameStoreOptions,
  contents: FileContentCache | null,
  signal: AbortSignal,
): Promise<FrameStore> {
  return (await openFrameWorkspace(layers, options, contents, signal)).store;
}
