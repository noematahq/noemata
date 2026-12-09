import type { Project } from '@noemata/project-config/project_config.ts';

/**
 * Returns a hint to run `noemata fetch` for a checkout of a deployment in the
 * file store. For a deployment on disk, it returns an empty string, because
 * there is nothing to fetch.
 */
export function fetchHint(project: Project): string {
  return project.config.fs && 'remote' in project.config.fs
    ? " Run `noemata fetch` to bring the deployment's version to disk."
    : '';
}
