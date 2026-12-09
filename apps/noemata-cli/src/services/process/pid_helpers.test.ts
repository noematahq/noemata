import { spawn, type ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { isAlive, stopByPid } from './pid_helpers.ts';

const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.pid && isAlive(child.pid)) {
      try {
        process.kill(child.pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
  }
});

/**
 * Spawn a long-lived node child running {@link body} and resolve once it
 * has printed `ready` — the body should do its setup (e.g. install a
 * SIGTERM handler) and then `console.log('ready')`, so we never signal
 * before that setup has run.
 */
async function spawnChild(body: string): Promise<number> {
  const child = spawn(process.execPath, ['-e', `${body}; console.log('ready');`], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  children.push(child);
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.stdout!.on('data', (chunk: Buffer) => {
      if (chunk.toString('utf-8').includes('ready')) {
        resolve();
      }
    });
  });
  if (!child.pid) {
    throw new Error('child has no pid');
  }
  return child.pid;
}

describe('stopByPid', () => {
  it('SIGTERMs a cooperative process and reports graceful', async () => {
    const pid = await spawnChild('setInterval(() => {}, 1000)');

    const result = await stopByPid(pid, { gracefulMs: 4000 });

    expect(result.graceful).toBe(true);
    expect(isAlive(pid)).toBe(false);
  });

  it('escalates to SIGKILL when the process ignores SIGTERM', async () => {
    const pid = await spawnChild("process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);");

    const result = await stopByPid(pid, { gracefulMs: 300, killMs: 4000 });

    expect(result.graceful).toBe(false);
    expect(isAlive(pid)).toBe(false);
  });

  it('treats an already-dead pid as graceful', async () => {
    const pid = await spawnChild('setInterval(() => {}, 1000)');
    process.kill(pid, 'SIGKILL');
    // Give the kernel a moment to reap.
    await new Promise((resolve) => setTimeout(resolve, 100));

    const result = await stopByPid(pid, { gracefulMs: 1000 });

    expect(result.graceful).toBe(true);
  });
});
