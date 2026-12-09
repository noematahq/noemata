import * as clack from '@clack/prompts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { describeError } from '@noemata/std/error.ts';
import {
  USER_REGISTRY_FILE,
  addToUserRegistry,
  registryFileFor,
} from '../project/user_registry.ts';

/**
 * Add the project to the per-user registry at `~/.noemata/registry.json`. A
 * failure is reported as a warning.
 */
export async function registerProject(project: Project): Promise<void> {
  try {
    const file = await registryFileFor(project);
    if (await addToUserRegistry(USER_REGISTRY_FILE, file)) {
      clack.log.info(`Registered ${file} in ${USER_REGISTRY_FILE}.`);
    }
  } catch (error) {
    clack.log.warn(
      `Could not register the project in ${USER_REGISTRY_FILE}: ${describeError(error)}`,
    );
  }
}
