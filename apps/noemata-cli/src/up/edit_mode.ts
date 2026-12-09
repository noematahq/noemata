import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import { EditModeRequiresRemoteError } from './edit_mode_errors.ts';

/**
 * Returns the `NOEMATA_*` variables that override the server config for one
 * `noemata compose up --edit` run. The server merges them over its config files. They
 * make the project directory the draft (`fs.remote.disk`) and turn off
 * workflow scheduling, so a checkout of a production config does not run
 * production workflows. `noemata.json` and the generated `server.yml` are not
 * changed. Throws `EditModeRequiresRemoteError` for a project that is not
 * `fs.remote`.
 */
export function editModeEnv(config: ProjectConfig): Record<string, string> {
  if (!config.fs || !('remote' in config.fs)) {
    throw new EditModeRequiresRemoteError();
  }
  return { NOEMATA_FS_REMOTE_DISK: 'true', NOEMATA_WORKFLOWS_ENABLED: 'false' };
}
