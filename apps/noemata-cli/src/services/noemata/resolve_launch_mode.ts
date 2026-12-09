import * as clack from '@clack/prompts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { DEV_LAUNCH_HINT, isDevLaunchAvailable } from './start.ts';

/**
 * Resolve the launch mode from the mutually exclusive `--dev` and `--prod`
 * flags. When neither flag is present, source checkouts use development mode
 * and installed CLIs use the production bundle.
 */
export function resolveDevMode(
  devFlag: boolean,
  prodFlag: boolean,
  devLaunchAvailable = isDevLaunchAvailable(),
): boolean {
  if (devFlag && prodFlag) {
    clack.log.error('Pass at most one of --dev / --prod.');
    throw new GracefulExitError(1);
  }
  if (devFlag && !devLaunchAvailable) {
    clack.log.error(DEV_LAUNCH_HINT);
    throw new GracefulExitError(1);
  }
  if (devFlag || prodFlag) {
    return devFlag;
  }
  return devLaunchAvailable;
}
