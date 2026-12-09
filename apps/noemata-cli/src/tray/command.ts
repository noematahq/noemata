import * as clack from '@clack/prompts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { runCLICommand } from '../run_cli_command.ts';
import { INSTALLED_TRAY_APP, installTray, removeTray } from './install_tray.ts';
import { TRAY_PLIST_FILE } from './launch_agent.ts';
import { TrayAppMissingError, TrayUnsupportedPlatformError } from './tray_errors.ts';

const USAGE = 'noemata tray install | noemata tray remove';

/** Installs or removes the macOS menu bar app and its login agent. */
export async function runTray(): Promise<void> {
  await runCLICommand(
    async ({ args }) => {
      const [action] = args.positionals;
      try {
        if (action === 'install') {
          await installTray();
          clack.log.success(
            `Installed ${INSTALLED_TRAY_APP} and started it. ${TRAY_PLIST_FILE} starts it at login.`,
          );
        } else if (action === 'remove') {
          await removeTray();
          clack.log.success(`Removed ${INSTALLED_TRAY_APP} and ${TRAY_PLIST_FILE}.`);
        } else {
          clack.log.error(`Usage: ${USAGE}`);
          throw new GracefulExitError(1);
        }
      } catch (error) {
        if (TrayAppMissingError.is(error) || TrayUnsupportedPlatformError.is(error)) {
          clack.log.error(error.message);
          throw new GracefulExitError(1);
        }
        throw error;
      }
    },
    {
      usage: USAGE,
      description:
        'Install or remove the Noemata menu bar app on macOS. The app lists registered projects and their managed service states. It can start or stop projects. `install` copies the app to `~/.noemata/Noemata.app` and starts it now and at login.',
      allowPositionals: true,
    },
  );
}
