import * as clack from '@clack/prompts';
import { describeError } from '@noemata/std/error.ts';
import { INSTALLED_TRAY_APP, installTray } from '../tray/install_tray.ts';

/** On macOS, install and start the tray app. A failure is reported as a warning. */
export async function installTrayOnInit(): Promise<void> {
  if (process.platform !== 'darwin') {
    return;
  }
  try {
    await installTray();
    clack.log.info(`Started the Noemata menu bar item from ${INSTALLED_TRAY_APP}.`);
  } catch (error) {
    clack.log.warn(`Could not install the Noemata menu bar item: ${describeError(error)}`);
  }
}
