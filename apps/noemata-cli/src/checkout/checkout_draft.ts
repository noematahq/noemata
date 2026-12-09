import { DiskLayer } from '@noemata/cwd/host/disk_layer';
import { isReservedProjectPath } from '../project/reserved_paths.ts';

/**
 * Returns the draft of a checkout, which is its project directory without the
 * paths the CLI manages (`isReservedProjectPath`). The layer has no watcher,
 * so it reads the disk on every listing.
 */
export function checkoutDraft(dir: string, signal: AbortSignal): DiskLayer {
  return new DiskLayer({ cwd: dir, changes: null, ignore: isReservedProjectPath, signal });
}
