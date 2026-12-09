import { spawn } from 'node:child_process';
import { platform } from 'node:os';
import { fileURLToPath } from 'node:url';
import { UnsupportedPlatformError } from '../errors.ts';

export type ViewerKind = 'speedscope' | 'chrome' | 'none';

function osOpenCommand(): string {
  const p = platform();
  if (p === 'darwin') {
    return 'open';
  }
  if (p === 'linux') {
    return 'xdg-open';
  }
  throw new UnsupportedPlatformError(p, 'auto-open');
}

/**
 * Launches the installed Speedscope CLI detached so its server can outlive the profiler.
 */
function openInSpeedscope(filePath: string): void {
  const cli = fileURLToPath(import.meta.resolve('speedscope/bin/cli.mjs'));
  const child = spawn(process.execPath, [cli, filePath], {
    stdio: 'ignore',
    detached: true,
  });
  child.unref();
}

/**
 * Best-effort: hand the file to the OS default opener. If the user has
 * `.cpuprofile` / `.heapprofile` / `.heapsnapshot` associated with Chrome
 * (or another viewer like VS Code), it will open there. On Linux without
 * a desktop association this typically fails silently.
 */
function openWithOs(filePath: string): void {
  const cmd = osOpenCommand();
  const child = spawn(cmd, [filePath], {
    stdio: 'ignore',
    detached: true,
  });
  child.unref();
}

export function openInViewer(filePath: string, viewer: ViewerKind): void {
  if (viewer === 'none') {
    return;
  }
  if (viewer === 'speedscope') {
    openInSpeedscope(filePath);
    return;
  }
  openWithOs(filePath);
}
