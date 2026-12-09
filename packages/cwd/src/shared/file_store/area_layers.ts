import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { CoordinatorLayer } from '../file_layer/coordinator_layer.ts';
import {
  narrowScope,
  type ConditionCheckingFileLayer,
  type ContentListingFileLayer,
  type FileScope,
} from '../file_layer/file_layer.ts';
import { WorkingDirectoryLayer } from '../file_layer/working_directory_layer.ts';
import type { File } from '../file_system/file.ts';
import type { WorkingDirectory } from '../working_directory/working_directory.ts';
import { areaScope, type FileStoreArea } from './file_store_areas.ts';

export interface AreaLayersOptions {
  /** Holds the files of the atomic areas as values. */
  coordinator: Coordinator;
  /** Holds the files of the eventual areas: the disk root, or the file store's `shared` namespace. */
  files: WorkingDirectory;
  areas: readonly FileStoreArea[];
}

/** The layer of one file-store area. */
export type AreaFileLayer = ConditionCheckingFileLayer & ContentListingFileLayer;

/**
 * One layer per file-store area, each serving the area's paths under
 * first-match ownership: an atomic area as coordinator values, an eventual
 * area as files of `files`. A working directory over these layers reads and
 * writes area files like any other, a write to an atomic area is
 * compare-and-swap, and a directory scoped to one area lists that area's layer
 * only.
 */
export function createAreaLayers(options: AreaLayersOptions): AreaFileLayer[] {
  return options.areas.map((area) => {
    const scope = areaScope(options.areas, area);
    return area.consistency === 'atomic'
      ? new CoordinatorLayer({ id: area.id, coordinator: options.coordinator, scope })
      : new WorkingDirectoryLayer({ id: area.id, directory: options.files, scope });
  });
}

/**
 * Returns the files selected by `scope` across the area layers. Each file's
 * contents and hash come from one layer read. The areas own disjoint paths,
 * so each file comes from one layer.
 */
export async function listAreaFiles(
  layers: readonly AreaFileLayer[],
  scope: FileScope,
  signal: AbortSignal,
): Promise<File[]> {
  const listings = await Promise.all(
    layers.flatMap((layer) => {
      const narrowed = narrowScope(scope, layer.serves);
      return narrowed === null ? [] : [layer.listFiles(narrowed, signal)];
    }),
  );
  return listings.flat();
}
