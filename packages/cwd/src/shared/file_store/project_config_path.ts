import { createPathMatcher } from '../file_system/path_pattern.ts';

/**
 * The paths of the project's config at the root of its directory: the
 * `noemata.json` marker, the `noemata.local.json` settings of one machine, the
 * workspace's `noemata.projects.json`, the `noemata.lock.json` version lock,
 * and the `config/` tree of service config.
 * The CLI manages these files, and no revision includes them. The names match
 * the CLI's project file names (`apps/noemata-cli/src/project/project_files.ts`
 * and `project_paths.ts`).
 */
export const PROJECT_CONFIG_PATTERNS = [
  'noemata.json',
  'noemata.local.json',
  'noemata.projects.json',
  'noemata.lock.json',
  'config',
  'config/**',
];

const matchProjectConfigPath = createPathMatcher({ patterns: PROJECT_CONFIG_PATTERNS });

/** Whether `path` is project config per {@link PROJECT_CONFIG_PATTERNS}. */
export function isProjectConfigPath(path: string): boolean {
  return matchProjectConfigPath(path);
}
