import { useEffect, useState } from 'react';
import { distinctUntilChanged, from, map, switchMap } from 'rxjs';
import type { FileEntry } from '@noemata/cwd/file_system';
import type { InstalledPack } from '@noemata/frames-store/pack_manifest.ts';
import { useWorkspaceContext } from './use_workspace_context.ts';

/** Installed packs by workspace directory, e.g. `@frames/@opentelemetry`. */
export type InstalledPacks = ReadonlyMap<string, InstalledPack>;

/**
 * Returns the packs whose manifests are published in the workspace, keyed by
 * directory, or `null` before the first listing. The listing is read again
 * when a frame tree change adds, removes, or changes a pack manifest.
 */
export function useInstalledPacks(): InstalledPacks | null {
  const { frameStore } = useWorkspaceContext();
  const [packs, setPacks] = useState<InstalledPacks | null>(null);
  useEffect(() => {
    const subscription = frameStore.frameTree$
      .pipe(
        map((tree) => tree.packs),
        distinctUntilChanged(sameManifests),
        switchMap(() => from(frameStore.listPacks())),
      )
      .subscribe((listed) => setPacks(new Map(listed.map((pack) => [pack.dir, pack]))));
    return () => subscription.unsubscribe();
  }, [frameStore]);
  return packs;
}

/** Whether two frame trees hold the same pack manifests at the same hashes. */
function sameManifests(
  a: ReadonlyMap<string, FileEntry>,
  b: ReadonlyMap<string, FileEntry>,
): boolean {
  return a.size === b.size && [...a].every(([path, entry]) => b.get(path)?.hash === entry.hash);
}
