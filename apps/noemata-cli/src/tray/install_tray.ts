import { existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { IS_PUBLISHED_BUNDLE } from '../published_bundle.ts';
import { SELF_ENTRY } from '../self_entry.ts';
import {
  TRAY_LABEL,
  TRAY_PLIST_FILE,
  loadLaunchAgent,
  unloadLaunchAgent,
  type LaunchAgent,
} from './launch_agent.ts';
import { TrayAppMissingError, TrayUnsupportedPlatformError } from './tray_errors.ts';

const APP_NAME = 'Noemata.app';

/** The installed copy of the tray app. */
export const INSTALLED_TRAY_APP = path.join(os.homedir(), '.noemata', APP_NAME);

/**
 * Returns the tray app path for a published CLI bundle or the source tree.
 */
export function shippedTrayApp(cliEntry: string): string {
  return IS_PUBLISHED_BUNDLE
    ? path.join(path.dirname(cliEntry), 'vendor', 'tray', APP_NAME)
    : path.resolve(path.dirname(cliEntry), '..', '..', 'tray', '.build', APP_NAME);
}

/** The login agent that runs the installed tray app. */
export const TRAY_LAUNCH_AGENT: LaunchAgent = {
  label: TRAY_LABEL,
  program: path.join(INSTALLED_TRAY_APP, 'Contents', 'MacOS', 'Noemata'),
};

/**
 * Copies the shipped tray app to {@link INSTALLED_TRAY_APP} and loads its login
 * agent, which starts the app now. Replaces any previous installation.
 */
export async function installTray(): Promise<void> {
  assertMacOS();
  const source = shippedTrayApp(SELF_ENTRY);
  if (!existsSync(source)) {
    throw new TrayAppMissingError(
      source,
      IS_PUBLISHED_BUNDLE
        ? 'This build of noemata was not built on macOS.'
        : 'Build it with `pnpm --filter @noemata/tray build:app`.',
    );
  }
  await unloadLaunchAgent(TRAY_LABEL);
  await fsp.rm(INSTALLED_TRAY_APP, { recursive: true, force: true });
  await fsp.mkdir(path.dirname(INSTALLED_TRAY_APP), { recursive: true });
  await fsp.cp(source, INSTALLED_TRAY_APP, { recursive: true, verbatimSymlinks: true });
  await loadLaunchAgent(TRAY_PLIST_FILE, TRAY_LAUNCH_AGENT);
}

/** Stops the app and removes its login agent and installed copy. */
export async function removeTray(): Promise<void> {
  assertMacOS();
  await unloadLaunchAgent(TRAY_LABEL);
  await Promise.all([
    fsp.rm(TRAY_PLIST_FILE, { force: true }),
    fsp.rm(INSTALLED_TRAY_APP, { recursive: true, force: true }),
  ]);
}

function assertMacOS(): void {
  if (process.platform !== 'darwin') {
    throw new TrayUnsupportedPlatformError(process.platform);
  }
}
