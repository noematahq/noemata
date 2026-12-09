import path from 'node:path';
import * as clack from '@clack/prompts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { describeError } from '@noemata/std/error.ts';
import { NOEMATA_PROJECT_CONFIG } from '../project/project_files.ts';
import { USER_REGISTRY_FILE, removeFromUserRegistry } from '../project/user_registry.ts';

/**
 * Remove the project's `noemata.json` from `~/.noemata/registry.json`. A
 * registered `noemata.projects.json` stays listed; `rm` unlinks the project
 * from that manifest separately. A failure is reported as a warning.
 */
export async function unregisterProject(project: Project): Promise<void> {
  const file = path.join(project.dir, NOEMATA_PROJECT_CONFIG);
  try {
    if (await removeFromUserRegistry(USER_REGISTRY_FILE, file)) {
      clack.log.success(`Removed ${file} from ${USER_REGISTRY_FILE}.`);
    }
  } catch (error) {
    clack.log.warn(`Could not update ${USER_REGISTRY_FILE}: ${describeError(error)}`);
  }
}
