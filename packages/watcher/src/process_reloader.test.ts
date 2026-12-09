import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { waitFor } from '@noemata/std/wait_for.ts';
import { ProcessReloader } from './process_reloader.ts';

const logger = new ServerLoggerProvider({ level: 'fatal' }).get();

/** Returns a child script that records its PID before running the supplied behavior. */
function childScript(pidsFile: string, behaviour: string): string {
  return [
    `import { appendFileSync } from 'node:fs';`,
    `appendFileSync(${JSON.stringify(pidsFile)}, process.pid + '\\n');`,
    behaviour,
  ].join('\n');
}

const IGNORES_SIGTERM = `process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);`;
const EXITS = `process.exit(1);`;
const RUNS = `setInterval(() => {}, 1000);`;

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('ProcessReloader', () => {
  let root: string;
  let script: string;
  let pidsFile: string;
  let reloader: ProcessReloader | null = null;

  const pids = (): number[] =>
    existsSync(pidsFile)
      ? readFileSync(pidsFile, 'utf-8')
          .split('\n')
          .filter((line) => line !== '')
          .map(Number)
      : [];

  const waitForChildren = async (count: number): Promise<number[]> => {
    await waitFor(() => pids().length >= count, 10_000);
    return pids();
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'process-reloader-'));
    script = join(root, 'child.mjs');
    pidsFile = join(root, 'pids.txt');
  });

  afterEach(async () => {
    // `stop` waits for the child, and some children ignore SIGTERM.
    reloader?.kill();
    await reloader?.stop();
    reloader = null;
    await rm(root, { recursive: true, force: true });
  });

  it('kills a child that ignores SIGTERM before restarting', async () => {
    await writeFile(script, childScript(pidsFile, IGNORES_SIGTERM));
    reloader = new ProcessReloader({ args: [script], root, logger });
    await reloader.start();
    const [first] = await waitForChildren(1);

    // Verify that the reloader starts a replacement after escalating the first child.
    await writeFile(script, childScript(pidsFile, RUNS));
    await waitForChildren(2);
    expect(isRunning(first!)).toBe(false);
    await writeFile(script, `${childScript(pidsFile, RUNS)}\n// 3`);

    expect((await waitForChildren(3)).length).toBe(3);
  }, 20_000);

  it('restarts after a child exits by itself', async () => {
    await writeFile(script, childScript(pidsFile, EXITS));
    reloader = new ProcessReloader({ args: [script], root, logger });
    await reloader.start();
    await waitForChildren(1);

    await writeFile(script, childScript(pidsFile, RUNS));
    await waitForChildren(2);
    await writeFile(script, `${childScript(pidsFile, RUNS)}\n// 3`);

    expect((await waitForChildren(3)).length).toBe(3);
  }, 20_000);
});
