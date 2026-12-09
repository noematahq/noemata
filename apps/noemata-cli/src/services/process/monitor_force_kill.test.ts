import { afterEach, describe, expect, it } from 'vitest';
import { Monitor } from './monitor.ts';
import { isAlive } from './pid_helpers.ts';

/**
 * A worker that spawns a SIGTERM-ignoring grandchild and reports its PID —
 * the `pnpm dev` → vite topology, where signalling the direct child alone
 * leaves the grandchild holding its port.
 */
const WORKER_SRC =
  "const cp=require('child_process');" +
  'const gc=cp.spawn(process.execPath,' +
  "['-e',\"process.on('SIGTERM',()=>{});setInterval(()=>{},1e9)\"],{stdio:'ignore'});" +
  "process.stdout.write('gc:'+gc.pid+'\\n');" +
  'setInterval(()=>{},1e9);';

function waitFor(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = (): void => {
      if (condition()) {
        resolve();
        return;
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error(`waitFor timed out after ${timeoutMs}ms`));
        return;
      }
      setTimeout(check, 10);
    };
    check();
  });
}

/**
 * The synchronous backstop an owner runs from `process.on('exit')`, where only
 * synchronous work is possible: an abrupt exit (uncaught throw, explicit
 * `process.exit`) must still reap the worker's whole subtree.
 *
 * Both owners — the attached `up` and the detached supervisor — spawn their
 * workers as their own group leaders, so the reaper has to signal the *worker's*
 * group. An owner that killed its own group instead would no longer reach it.
 */
describe('Monitor.forceKillSync', () => {
  let monitor: Monitor | undefined;
  let grandchildPid: number | undefined;

  afterEach(async () => {
    await monitor?.stop().catch(() => {});
    monitor = undefined;
    if (grandchildPid !== undefined && isAlive(grandchildPid)) {
      try {
        process.kill(grandchildPid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
    grandchildPid = undefined;
  });

  it('reaps the worker and its grandchild', async () => {
    monitor = new Monitor({
      command: [process.execPath, '-e', WORKER_SRC],
      sleep: [1_000],
      maxRestarts: 0,
      killTimeoutMs: 1_000,
      stdio: ['ignore', 'pipe', 'ignore'],
      detached: true,
    });

    let out = '';
    monitor.on('stdout', (chunk: Buffer) => {
      out += chunk.toString('utf-8');
    });
    monitor.start();

    await waitFor(() => /gc:(\d+)/.test(out));
    grandchildPid = Number(/gc:(\d+)/.exec(out)?.[1]);
    expect(isAlive(grandchildPid)).toBe(true);

    monitor.forceKillSync();

    await waitFor(() => !isAlive(grandchildPid as number));
    expect(isAlive(grandchildPid)).toBe(false);
  });
});
