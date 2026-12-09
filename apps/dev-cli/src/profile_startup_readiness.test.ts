import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { READY_SENTINEL } from '@noemata/app-bootstrap/ready_signal.ts';
import { waitForStartupReady } from './profile_startup_readiness.ts';

it.each(['API ready at http://127.0.0.1:3210', 'No process components enabled'])(
  'profiles readiness after the message %s',
  async (message) => {
    const directory = mkdtempSync(path.join(tmpdir(), 'startup-readiness-'));
    const log = path.join(directory, 'server.log');
    const started = process.hrtime.bigint();
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
    const exited = once(child, 'exit');
    try {
      appendFileSync(log, `${message}\n`);
      const ready = waitForStartupReady(log, child, 5000, started);
      appendFileSync(log, `${READY_SENTINEL}\n`);
      await expect(ready).resolves.toBeGreaterThanOrEqual(0);
      expect(child.exitCode).toBeNull();
    } finally {
      child.kill('SIGTERM');
      await exited;
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

it('rejects a process that exits before the readiness sentinel', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'startup-readiness-'));
  const child = spawn(process.execPath, ['-e', 'process.exit(1)']);
  try {
    await once(child, 'exit');
    await expect(
      waitForStartupReady(path.join(directory, 'server.log'), child, 5000, process.hrtime.bigint()),
    ).rejects.toThrow(`Server exited before "${READY_SENTINEL}"`);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
