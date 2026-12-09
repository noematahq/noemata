import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { shippedTrayApp, TRAY_LAUNCH_AGENT } from './install_tray.ts';

describe('tray installation', () => {
  it('finds the app built in the source tree', () => {
    expect(shippedTrayApp('/repo/apps/noemata-cli/src/main.ts')).toBe(
      '/repo/apps/tray/.build/Noemata.app',
    );
  });

  it('sets the login agent program to the installed app executable', () => {
    expect(TRAY_LAUNCH_AGENT).toEqual({
      label: 'sh.noemata.tray',
      program: path.join(os.homedir(), '.noemata', 'Noemata.app', 'Contents', 'MacOS', 'Noemata'),
    });
  });
});
