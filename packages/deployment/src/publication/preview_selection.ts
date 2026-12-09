import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import { resolveAffectedTargets } from '@noemata/frames/shared/store/frame_dependency_graph.ts';

export interface PreviewSelection {
  /** The changed paths and the files they affect in either revision. */
  paths: Set<string>;
  /** The changed paths that affect each file in `paths`, including the file itself when it changed. */
  causes: Map<string, Set<string>>;
}

/**
 * Returns changed paths and the files they affect in either revision, with
 * the changed paths recorded as causes for each selected file.
 */
export async function previewSelection(
  served: FrameStore,
  proposed: FrameStore,
  changed: readonly string[],
): Promise<PreviewSelection> {
  const targets = await Promise.all(
    [served, proposed].map((store) => resolveAffectedTargets(store, changed)),
  );
  const causes = new Map(changed.map((path) => [path, new Set([path])]));
  for (const [path, from] of targets.flatMap((target) => [...target.causes])) {
    causes.set(path, new Set([...(causes.get(path) ?? []), ...from]));
  }
  return { paths: new Set(causes.keys()), causes };
}
