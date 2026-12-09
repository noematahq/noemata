import * as clack from '@clack/prompts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import {
  USER_REGISTRY_FILE,
  collectRegisteredProjects,
  type RegisteredProjects,
} from './user_registry.ts';
import { InvalidUserRegistryError } from './user_registry_errors.ts';

/** The projects in `~/.noemata/registry.json`. Prints the error and exits `1` when the registry is invalid. */
export async function registeredProjectsOrExit(): Promise<RegisteredProjects> {
  try {
    return await collectRegisteredProjects(USER_REGISTRY_FILE);
  } catch (error) {
    if (InvalidUserRegistryError.is(error)) {
      clack.log.error(error.message);
      throw new GracefulExitError(1);
    }
    throw error;
  }
}
