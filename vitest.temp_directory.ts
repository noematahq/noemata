import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Vitest global setup: makes `os.tmpdir()` in every test worker resolve to one
 * directory per run, and removes that directory when the run ends.
 *
 * Vitest stops a fork worker with SIGTERM, so `process.on('exit')` cleanup in
 * a worker does not run. The removal here runs in the main process.
 */
export default function setup(): () => void {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'noemata-test-run-'));
  // POSIX reads TMPDIR; Windows reads TEMP, then TMP.
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) {
    process.env[name] = directory;
  }
  const remove = (): void => fs.rmSync(directory, { recursive: true, force: true });
  // On SIGINT or SIGTERM Vitest calls `process.exit()` without running the teardown.
  process.once('exit', remove);
  return remove;
}
