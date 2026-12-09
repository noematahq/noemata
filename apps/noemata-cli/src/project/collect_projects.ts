import type { Project } from '@noemata/project-config/project_config.ts';
import { getProject, getProjectAt, getProjectsConfig } from './project_files.ts';

export interface ProjectListing {
  project: Project;
  /** The project containing {@link cwd} (resolved by `getProject`). */
  isCurrent: boolean;
}

export interface CollectedProjects {
  projects: ProjectListing[];
  /**
   * Directories listed in `noemata.projects.json` that no longer hold a
   * `noemata.json` of their own (moved or deleted). Surfaced so `ls` can flag
   * the stale registry entries rather than silently dropping them.
   */
  stale: string[];
}

/**
 * Collect every Noemata project discoverable from {@link cwd}: the entries in
 * the nearest `noemata.projects.json` manifest, plus the project containing
 * {@link cwd} (covering the common single-project setup, which writes no
 * manifest). Deduplicated by directory and sorted by path.
 */
export async function collectProjects(cwd: string): Promise<CollectedProjects> {
  const [manifest, current] = await Promise.all([getProjectsConfig(cwd), getProject(cwd)]);

  const dirs = new Set<string>();
  for (const entry of manifest?.projects ?? []) {
    dirs.add(entry.dir);
  }
  if (current) {
    dirs.add(current.dir);
  }

  const loaded = await Promise.all(
    [...dirs].map(async (dir) => ({ dir, project: await getProjectAt(dir) })),
  );

  const projects: ProjectListing[] = [];
  const stale: string[] = [];
  for (const { dir, project } of loaded) {
    if (project) {
      projects.push({ project, isCurrent: current?.dir === dir });
    } else {
      stale.push(dir);
    }
  }

  projects.sort((a, b) => a.project.dir.localeCompare(b.project.dir));
  stale.sort();

  return { projects, stale };
}
