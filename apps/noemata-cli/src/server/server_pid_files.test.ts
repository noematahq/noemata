import { execFile } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

const MODULE = path.resolve(import.meta.dirname, 'server_pid_files.ts');
const PATHS_MODULE = path.resolve(import.meta.dirname, '../project/project_paths.ts');

let root: string;

beforeEach(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-server-pid-'));
  await fsp.writeFile(path.join(root, 'noemata.json'), '{}');
});

afterEach(async () => {
  await fsp.rm(root, { recursive: true, force: true });
});

/**
 * Run {@link body} in a child process against a project at {@link root}, with
 * `registerServerPidFiles` and the project's paths in scope, and return what it
 * printed. A child rather than an inline call because the function registers a
 * `process.on('exit')` listener — in-process that would attach to the test
 * runner, and the exit half of the behaviour could not be observed at all.
 */
async function runInChild(body: string): Promise<string> {
  const source = `
    const { registerServerPidFiles, ServerAlreadyRunningError } = await import(${JSON.stringify(MODULE)});
    const { getProjectPaths } = await import(${JSON.stringify(PATHS_MODULE)});
    const paths = getProjectPaths({ name: 'p', dir: ${JSON.stringify(root)}, config: {} });
    ${body}
  `;
  const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', source]);
  return stdout;
}

const runDir = (): string => path.join(root, '.data', 'run');

/** The `.data/run` directory's contents, sorted, or `[]` when it doesn't exist. */
async function runDirEntries(): Promise<string[]> {
  return (await fsp.readdir(runDir()).catch(() => [])).sort();
}

/** Write a supervisor PID file naming {@link pid}, as a previous owner would have. */
async function seedSupervisorPidFile(pid: number): Promise<void> {
  await fsp.mkdir(runDir(), { recursive: true });
  await fsp.writeFile(
    path.join(runDir(), 'noemata.supervisor.pid'),
    JSON.stringify({ service: 'noemata', pid, startedAt: new Date().toISOString() }),
  );
}

describe('registerServerPidFiles', () => {
  it('claims both the worker and supervisor files for the current process', async () => {
    const stdout = await runInChild(`
      await registerServerPidFiles(paths, 30_000);
      const fsp = await import('node:fs/promises');
      const path = await import('node:path');
      const read = async (name) =>
        JSON.parse(await fsp.readFile(path.join(paths.runDir, name), 'utf-8'));
      console.log(JSON.stringify({
        worker: await read('noemata.pid'),
        supervisor: await read('noemata.supervisor.pid'),
        pid: process.pid,
      }));
      process.exit(0);
    `);

    const { worker, supervisor, pid } = JSON.parse(stdout) as {
      worker: Record<string, unknown>;
      supervisor: Record<string, unknown>;
      pid: number;
    };

    // Both name this process: with no supervisor there is no second PID to
    // record, and `down` must signal the one that holds the port.
    expect(worker).toEqual({
      service: 'noemata',
      pid,
      startedAt: expect.any(String),
      stopTimeoutMs: 30_000,
    });
    expect(supervisor).toEqual({
      service: 'noemata',
      pid,
      startedAt: expect.any(String),
      stopTimeoutMs: 30_000,
      // Shares its parent's process group (a terminal, systemd, PID 1), so
      // `down` signals the PID instead of group-killing the user's own shell.
      detached: false,
    });
  });

  it('removes both files when the process exits', async () => {
    await runInChild('await registerServerPidFiles(paths); process.exit(0);');
    expect(await runDirEntries()).toEqual([]);
  });

  it('refuses to take the files from a live owner, and leaves them intact', async () => {
    // `up` is protected from this by its port preflight, which `server` skips.
    // Without the check, a second `server` would claim the files, fail to bind,
    // and delete them on the way out — orphaning the running server.
    await seedSupervisorPidFile(process.pid);

    const stdout = await runInChild(`
      try {
        await registerServerPidFiles(paths, 30_000);
        console.log('claimed');
      } catch (err) {
        console.log(ServerAlreadyRunningError.is(err) ? 'refused' : \`wrong: \${err}\`);
      }
      process.exit(0);
    `);

    expect(stdout.trim()).toBe('refused');
    // The live owner's record survives, and no worker file was written.
    const supervisor = JSON.parse(
      await fsp.readFile(path.join(runDir(), 'noemata.supervisor.pid'), 'utf-8'),
    ) as { pid: number };
    expect(supervisor.pid).toBe(process.pid);
    expect(await runDirEntries()).toEqual(['noemata.supervisor.pid']);
  });

  it('claims files left behind by a dead owner', async () => {
    // A stale file from a SIGKILLed server must not wedge every later start.
    // PID 0 is never a live process for `process.kill(pid, 0)` purposes here.
    await seedSupervisorPidFile(2 ** 22);

    const stdout = await runInChild(
      "await registerServerPidFiles(paths); console.log('claimed'); process.exit(0);",
    );

    expect(stdout.trim()).toBe('claimed');
    expect(await runDirEntries()).toEqual([]);
  });

  it('leaves the files behind when killed outright, for a liveness check to reap', async () => {
    // SIGKILL fires no exit handler, so cleanup cannot run. Pinned because it
    // is the documented reason `status`/`down`/`kill` judge a PID file by
    // whether its process is still alive rather than by its presence.
    await runInChild(`
      await registerServerPidFiles(paths, 30_000);
      process.kill(process.pid, 'SIGKILL');
      await new Promise((resolve) => setTimeout(resolve, 5000));
    `).catch(() => '');

    expect(await runDirEntries()).toEqual(['noemata.pid', 'noemata.supervisor.pid']);
  });

  it('does not delete PID files another process has since claimed', async () => {
    // Compare-and-delete: a restart that reclaimed the files while we were
    // shutting down must keep its own records.
    const stdout = await runInChild(`
      await registerServerPidFiles(paths, 30_000);
      const fsp = await import('node:fs/promises');
      const path = await import('node:path');
      // A later owner rewrites both files before our exit listener runs.
      for (const name of ['noemata.pid', 'noemata.supervisor.pid']) {
        await fsp.writeFile(
          path.join(paths.runDir, name),
          JSON.stringify({ service: 'noemata', pid: 999999, startedAt: 'later' }),
        );
      }
      console.log('handed over');
      process.exit(0);
    `);

    expect(stdout.trim()).toBe('handed over');
    expect(await runDirEntries()).toEqual(['noemata.pid', 'noemata.supervisor.pid']);
  });
});
