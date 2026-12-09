import { isProjectConfigPath } from '@noemata/cwd/file_store/project_config_path';
import { STATE_DIR } from './project_paths.ts';

/**
 * Returns whether `path` (project-relative and `/`-separated) is project
 * config that the CLI manages (`isProjectConfigPath`) or is in the `.data/`
 * state directory. These paths are never published. Without this check, a
 * fetch from an empty deployment would remove the project marker, and
 * `getProject` could not resolve the project.
 */
export function isReservedProjectPath(path: string): boolean {
  return isProjectConfigPath(path) || path === STATE_DIR || path.startsWith(`${STATE_DIR}/`);
}
