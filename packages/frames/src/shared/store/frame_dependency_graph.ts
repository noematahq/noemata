import { pathToFrameDocumentId, pathToPageId } from '@noemata/frames-store/get_frame_paths.ts';
import {
  fileKindOf,
  isFileOfKind,
  isOverlayPath,
  toBasePath,
} from '@noemata/frames-store/file_kinds.ts';
import { isPackManifestPath, packManifestPathsOf } from '@noemata/frames-store/pack_manifest.ts';
import type { FrameStore } from './frame_store.ts';

/** Returns whether `path` names a file used by frame validation. */
function isFrameDependencyFile(path: string): boolean {
  return fileKindOf(path)?.affectsValidation ?? false;
}

export interface AffectedTargets {
  /** Workspace paths selected for revalidation. */
  paths: Set<string>;
  /**
   * The changed paths that select each path in `paths`. A dependency is
   * tracked per file, so a changed template is listed for every workflow in a
   * workflows file that reads it in any of its workflows.
   */
  causes: Map<string, Set<string>>;
}

/**
 * Selects frame, page, template, workflow, resource, and connector files for
 * validation when changed paths affect them. A workflow file depends on the
 * template, connector, and secret files its workflows read. Changed manifests
 * and changed or deleted files in directories with published manifests are
 * selected so `validateAll` checks pack contents against their recorded hashes.
 */
export async function resolveAffectedTargets(
  frameStore: FrameStore,
  changedPaths: Iterable<string>,
): Promise<AffectedTargets> {
  const tree = frameStore.getFrameTree();
  /** The changed paths behind each dependency path a change touches. */
  const relevant = new Map<string, Set<string>>();
  const changedOverlays = new Set<string>();
  const causes = new Map<string, Set<string>>();
  const addTo = (map: Map<string, Set<string>>, path: string, from: Iterable<string>) => {
    const set = map.get(path) ?? new Set<string>();
    for (const cause of from) {
      set.add(cause);
    }
    map.set(path, set);
  };
  const select = (path: string, from: Iterable<string>) => addTo(causes, path, from);
  for (const path of changedPaths) {
    // Workflows pin the secret declarations they read.
    if (isFileOfKind(path, 'secret')) {
      addTo(relevant, path, [path]);
    }
    if (
      isPackManifestPath(path)
        ? tree.packs.has(path)
        : packManifestPathsOf(path).some((manifest) => tree.packs.has(manifest))
    ) {
      select(path, [path]);
    }
    if (isOverlayPath(path)) {
      // Validate the base path because its merged overlay result changed.
      const basePath = toBasePath(path);
      if (basePath !== null && isFrameDependencyFile(basePath)) {
        addTo(relevant, basePath, [path]);
        changedOverlays.add(path);
      }
      continue;
    }
    if (isFrameDependencyFile(path)) {
      addTo(relevant, path, [path]);
    }
  }
  const result = () => ({ paths: new Set(causes.keys()), causes });

  if (relevant.size === 0) {
    return result();
  }

  // Validate changed dependency files that exist in the tree.
  for (const [path, from] of relevant) {
    if (tree.entries.has(path)) {
      select(path, from);
    }
  }

  // An overlay whose base is missing from the tree is an orphan no routable
  // target reaches; select the overlay itself so `validateAll` reports the
  // missing-base error rather than passing silently (design §6.2).
  for (const overlayPath of changedOverlays) {
    const basePath = toBasePath(overlayPath);
    if (basePath !== null && !tree.entries.has(basePath)) {
      select(overlayPath, [overlayPath]);
    }
  }

  const targets: Array<{ routeId: string; path: string }> = [];
  for (const path of tree.entries.keys()) {
    if (isFileOfKind(path, 'frame')) {
      targets.push({ routeId: pathToFrameDocumentId(path), path });
    } else if (isFileOfKind(path, 'page')) {
      targets.push({ routeId: pathToPageId(path), path });
    }
  }

  // Cache route dependencies shared by frame and resource targets.
  const routeDependencies = new Map<string, Promise<Set<string>>>();
  const dependenciesOf = (routeId: string): Promise<Set<string>> => {
    let dependencies = routeDependencies.get(routeId);
    if (dependencies === undefined) {
      dependencies = frameStore.getRouteDependencies(routeId);
      routeDependencies.set(routeId, dependencies);
    }
    return dependencies;
  };
  const resourcesFiles = [...tree.entries.keys()].filter((path) => isFileOfKind(path, 'resources'));
  const workflowsFiles = [...tree.entries.keys()].filter((path) => isFileOfKind(path, 'workflows'));
  // A connectors file depends on the template files it uses. A workflow depends
  // on the connectors files it names and on their dependencies; those edges are
  // followed only when a change can reach a connectors file.
  const connectorsFiles = [...tree.entries.keys()].filter((path) =>
    isFileOfKind(path, 'connectors'),
  );
  const connectorsDependencies = await Promise.all(
    connectorsFiles.map(async (path) => ({
      path,
      deps: [path, ...(await frameStore.getConnectorsTemplateFiles(path))],
    })),
  );
  // A deleted connectors file is absent from the tree but still a changed path.
  const connectorCallers =
    [...relevant.keys()].some((path) => isFileOfKind(path, 'connectors')) ||
    connectorsDependencies.some(({ deps }) => deps.some((dep) => relevant.has(dep)))
      ? [...tree.entries.keys()].filter((path) => isFileOfKind(path, 'workflows'))
      : [];
  // Include lazy guide templates only when a templates file changed.
  const templatesChanged = [...relevant.keys()].some((path) => isFileOfKind(path, 'templates'));
  const [closures, resourcesDependencies, workflowsDependencies, connectorDependencies] =
    await Promise.all([
      Promise.all(
        targets.map(async (target) => ({
          target,
          deps: await dependenciesOf(target.routeId).catch(() => new Set<string>([target.path])),
        })),
      ),
      // Track the host route and template files referenced by a resources file.
      Promise.all(
        resourcesFiles.map(async (path) => {
          const host = frameStore.getFileFrame(path);
          const [route, templates] = await Promise.all([
            host === null
              ? new Set<string>()
              : dependenciesOf(host.frameId).catch(() => new Set([host.framePath])),
            frameStore.getResourcesTemplateFiles(path).catch(() => []),
          ]);
          return { path, deps: [...route, ...templates] };
        }),
      ),
      // A workflow runs on the frame hosting its file, so it depends on
      // what that route reads: the scope chain above a concrete folder included.
      // It also depends on the template, connectors, and secret files it reads.
      Promise.all(
        workflowsFiles.map(async (path) => {
          const host = frameStore.getFileFrame(path);
          const [route, files] = await Promise.all([
            host === null
              ? new Set<string>()
              : dependenciesOf(host.frameId).catch(() => new Set([host.framePath])),
            frameStore.getWorkflowFileDependencies(path, { lazyTemplates: templatesChanged }),
          ]);
          return { path, deps: [...route, ...files] };
        }),
      ),
      Promise.all(
        connectorCallers.map(async (path) => ({
          path,
          deps: await frameStore.getWorkflowConnectorFiles(path).catch(() => []),
        })),
      ),
    ]);

  for (const { path, deps } of [
    ...closures.map(({ target, deps }) => ({ path: target.path, deps })),
    ...resourcesDependencies,
    ...workflowsDependencies,
    ...connectorsDependencies,
    ...connectorDependencies,
  ]) {
    for (const dep of deps) {
      const from = relevant.get(dep);
      if (from !== undefined) {
        select(path, from);
      }
    }
  }

  return result();
}
