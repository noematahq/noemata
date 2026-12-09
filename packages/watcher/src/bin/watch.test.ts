import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { waitFor } from '@noemata/std/wait_for.ts';

const WATCH = fileURLToPath(new URL('./watch.ts', import.meta.url));

/**
 * A child that starts a grandchild ignoring SIGTERM, logs both PIDs and each
 * SIGTERM, and exits 2 s after the first.
 */
function drainingChild(log: string): string {
  return [
    `import { spawn } from 'node:child_process';`,
    `import { appendFileSync } from 'node:fs';`,
    `const log = (line) => appendFileSync(${JSON.stringify(log)}, line + '\\n');`,
    `const grandchild = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], { stdio: 'ignore' });`,
    `log('grandchild ' + grandchild.pid);`,
    `let signals = 0;`,
    `process.on('SIGTERM', () => {`,
    `  log('sigterm ' + ++signals);`,
    `  if (signals === 1) { setTimeout(() => { log('drained'); process.exit(0); }, 2000); }`,
    `});`,
    `log('pid ' + process.pid);`,
    `setInterval(() => {}, 1000);`,
  ].join('\n');
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

let root: string;
let log: string;
let watcher: ChildProcess | null = null;
/** The child's process group, which the watched child leads. */
let childGroup: number | null = null;

const lines = (): string[] =>
  existsSync(log) ? readFileSync(log, 'utf-8').split('\n').filter(Boolean) : [];

/** Starts `watch` as the leader of its own process group, as a supervisor starts `pnpm dev`. */
async function startWatcher(): Promise<{
  watcher: ChildProcess;
  childPid: number;
  grandchildPid: number;
}> {
  const script = join(root, 'child.mjs');
  await writeFile(script, drainingChild(log));
  watcher = spawn(process.execPath, [WATCH, script], { detached: true, stdio: 'ignore' });
  await waitFor(() => lines().some((line) => line.startsWith('pid ')), 15_000);
  const pidOf = (prefix: string) =>
    Number(
      lines()
        .find((line) => line.startsWith(prefix))!
        .slice(prefix.length),
    );
  childGroup = pidOf('pid ');
  return { watcher, childPid: childGroup, grandchildPid: pidOf('grandchild ') };
}

function exited(process: ChildProcess): Promise<void> {
  return process.exitCode !== null || process.signalCode !== null
    ? Promise.resolve()
    : new Promise((resolve) => process.once('exit', () => resolve()));
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'watch-bin-'));
  log = join(root, 'log.txt');
});

afterEach(async () => {
  if (watcher?.pid !== undefined && watcher.exitCode === null && watcher.signalCode === null) {
    process.kill(-watcher.pid, 'SIGKILL');
  }
  watcher = null;
  if (childGroup !== null) {
    try {
      process.kill(-childGroup, 'SIGKILL');
    } catch {
      // The group has no live member.
    }
  }
  childGroup = null;
  await rm(root, { recursive: true, force: true });
});

it('lets the child finish its shutdown when the watcher group gets SIGTERM, then reaps its group', async () => {
  const { watcher, childPid, grandchildPid } = await startWatcher();
  process.kill(-watcher.pid!, 'SIGTERM');
  await exited(watcher);
  expect(lines()).toEqual([
    `grandchild ${grandchildPid}`,
    `pid ${childPid}`,
    'sigterm 1',
    'drained',
  ]);
  await waitFor(() => !isRunning(childPid) && !isRunning(grandchildPid), 10_000);
}, 30_000);

it('stops the child and its subprocesses when the watcher group is killed', async () => {
  const { watcher, childPid, grandchildPid } = await startWatcher();
  process.kill(-watcher.pid!, 'SIGKILL');
  await exited(watcher);
  await waitFor(() => !isRunning(childPid) && !isRunning(grandchildPid), 10_000);
  expect(lines()).toEqual([`grandchild ${grandchildPid}`, `pid ${childPid}`]);
}, 30_000);
