import path from 'node:path';
import { createPathMatcher } from '@noemata/cwd/file_system';
import { resolveAffectedTargets } from '@noemata/frames/shared/store/frame_dependency_graph.ts';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import { projectResourceChecks, projectSQLDriver } from '../project/db/project_resource_checks.ts';
import { openCheckoutFrameStore } from '../project/checkout_frame_store.ts';

export interface AffectedFrameOptions {
  project: Project;
  fileInputs: string[];
  cwd: string;
  overrides?: boolean;
  /** Checks the credentials that the checkout's secret declarations select. */
  credentials: CredentialClient;
  signal: AbortSignal;
}

export interface FrameSelection {
  store: FrameStore;
  only: ReadonlySet<string>;
}

export type AffectedFrameSelection =
  { noMatch: {} } | { noFrames: {} } | { selected: FrameSelection };

/** Opens the checkout and selects files affected by the supplied paths and globs. */
export async function selectAffectedFrames(
  options: AffectedFrameOptions,
): Promise<AffectedFrameSelection> {
  const { project, signal, overrides, fileInputs, cwd, credentials } = options;
  const store = await openCheckoutFrameStore(
    { dir: project.dir, signal },
    {
      overlays: { overrides },
      dialect: projectSQLDriver(project).viewDialect,
      resources: projectResourceChecks(project),
      credentials,
      planner: null,
    },
  );
  const changedPaths = toWorkspacePaths(fileInputs, project.dir, cwd, store.getFrameTree().entries);
  if (changedPaths.length === 0) {
    return { noMatch: {} };
  }
  const { paths } = await resolveAffectedTargets(store, changedPaths);
  return paths.size === 0 ? { noFrames: {} } : { selected: { store, only: paths } };
}

/**
 * Normalize file inputs to workspace paths (`@frames/…`) for the tree at
 * {@link projectDir}. Globs (`*` / `?`) match against the tree's file paths;
 * everything else is a concrete path — resolved project-relative first (so a
 * workspace path like `@frames/x.frame.json` works with `--project`), then
 * cwd-relative, keeping whichever lands inside the project. Absolute paths (the
 * hook's payload) resolve the same either way. Inputs outside the project are
 * dropped.
 */
export function toWorkspacePaths(
  inputs: string[],
  projectDir: string,
  cwd: string,
  treeEntries: ReadonlyMap<string, unknown>,
): string[] {
  const out = new Set<string>();
  for (const raw of inputs) {
    if (/[*?]/.test(raw)) {
      let matcher: (candidate: string) => boolean;
      try {
        matcher = createPathMatcher({ patterns: [raw] });
      } catch {
        // A pattern outside the supported glob subset (character classes,
        // groups, backslash escapes) — skip it rather than throw. `{`/`}` are
        // fine: they match literally, so a glob can span a `{Param}` segment.
        continue;
      }
      for (const treePath of treeEntries.keys()) {
        if (matcher(treePath)) {
          out.add(treePath);
        }
      }
      continue;
    }
    // `path.resolve` ignores the base for an absolute `raw`, so both candidates
    // collapse to it; for a relative `raw` they cover the two natural roots.
    for (const base of [projectDir, cwd]) {
      const relative = path.relative(projectDir, path.resolve(base, raw));
      if (relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)) {
        out.add(relative.split(path.sep).join('/'));
        break;
      }
    }
  }
  return [...out];
}
