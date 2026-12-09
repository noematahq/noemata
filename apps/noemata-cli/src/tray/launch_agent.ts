import { execFile } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** The launchd label of the tray's login agent; `apps/tray/build_app.ts` uses it as the bundle identifier. */
export const TRAY_LABEL = 'sh.noemata.tray';

/** The plist file of the tray's login agent. */
export const TRAY_PLIST_FILE = path.join(
  os.homedir(),
  'Library',
  'LaunchAgents',
  `${TRAY_LABEL}.plist`,
);

export interface LaunchAgent {
  label: string;
  /** Absolute path of the executable that launchd runs, without arguments. */
  program: string;
}

/**
 * Render a launchd agent that starts at login and restarts when the program
 * exits with a non-zero code. Quitting from the menu exits with code 0, which
 * leaves the agent stopped until the next login.
 */
export function renderLaunchAgent(agent: LaunchAgent): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXML(agent.label)}</string>
  <key>Program</key>
  <string>${escapeXML(agent.program)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ProcessType</key>
  <string>Interactive</string>
</dict>
</plist>
`;
}

/** Writes the agent plist and loads the agent into the user's GUI session. */
export async function loadLaunchAgent(plistFile: string, agent: LaunchAgent): Promise<void> {
  await fsp.mkdir(path.dirname(plistFile), { recursive: true });
  await fsp.writeFile(plistFile, renderLaunchAgent(agent), 'utf-8');
  await run('launchctl', ['bootstrap', guiDomain(), plistFile]);
}

/** Stops and unloads the agent when it is loaded. */
export async function unloadLaunchAgent(label: string): Promise<void> {
  try {
    await run('launchctl', ['bootout', `${guiDomain()}/${label}`]);
  } catch (error) {
    // `launchctl` uses these codes when the agent is not loaded.
    if (!(isExecError(error) && (error.code === 3 || error.code === 113))) {
      throw error;
    }
  }
}

function guiDomain(): string {
  return `gui/${os.userInfo().uid}`;
}

function escapeXML(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function isExecError(error: unknown): error is Error & { code: number } {
  return error instanceof Error && 'code' in error && typeof error.code === 'number';
}
