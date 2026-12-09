import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const entry = fileURLToPath(new URL('./main.ts', import.meta.url));

describe('CLI command routing', () => {
  it('dispatches every compose command with its own options', async () => {
    const commands = ['up', 'stop', 'kill', 'status'];
    const help = await Promise.all(
      commands.map(async (command) => {
        const { stdout, stderr } = await execFileAsync(
          process.execPath,
          [entry, 'compose', command, '--help'],
          { timeout: 20_000 },
        );
        return {
          command,
          usage: stdout.split('\n').find((line) => line.startsWith('Usage:')),
          stderr,
        };
      }),
    );
    expect(help).toEqual(
      commands.map((command) => ({
        command,
        usage: expect.stringContaining(`noemata compose ${command}`),
        stderr: '',
      })),
    );
  }, 30_000);

  it('dispatches every demo command with its own options', async () => {
    const commands = ['start', 'stop', 'status', 'rm'];
    const help = await Promise.all(
      commands.map(async (command) => {
        const { stdout } = await execFileAsync(
          process.execPath,
          [entry, 'demo', command, '--help'],
          {
            timeout: 20_000,
          },
        );
        return { command, usage: stdout.split('\n').find((line) => line.startsWith('Usage:')) };
      }),
    );
    expect(help).toEqual(
      commands.map((command) => ({
        command,
        usage: expect.stringContaining(`noemata demo ${command}`),
      })),
    );
    await expect(execFileAsync(process.execPath, [entry, 'demo', 'nope'])).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('Unknown demo command: nope'),
    });
  }, 30_000);

  it('lists the compose namespace and rejects the removed root commands', async () => {
    const { stdout } = await execFileAsync(process.execPath, [entry, '--help']);
    const commandNames = stdout
      .split('\n')
      .filter((line) => /^ {2}\w/.test(line))
      .map((line) => line.trim().split(/\s/)[0]);
    expect(commandNames).toContain('compose');
    expect(commandNames).toContain('demo');
    for (const command of ['up', 'down', 'kill']) {
      expect(commandNames).not.toContain(command);
    }
    // `status` reports the draft; service status is `compose status`.
    const status = await execFileAsync(process.execPath, [entry, 'status', '--help']);
    expect(status.stdout).toContain('Usage: noemata status');
    await Promise.all(
      ['up', 'down', 'kill'].map(async (command) => {
        await expect(
          execFileAsync(process.execPath, [entry, command, '--help']),
        ).rejects.toMatchObject({
          code: 1,
          stderr: expect.stringContaining(`Unknown command: ${command}`),
        });
      }),
    );
  }, 30_000);

  it('exposes head recovery under publish and rejects the removed init flag', async () => {
    const { stdout } = await execFileAsync(process.execPath, [entry, 'publish', '--help'], {
      timeout: 20_000,
    });
    expect(stdout).toContain('--restore-head');
    await expect(
      execFileAsync(process.execPath, [entry, 'init', '--restore-head', 'revision', '--help'], {
        timeout: 20_000,
      }),
    ).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('restore-head') });
  }, 30_000);

  it('dispatches resource and rejects the removed resources command', async () => {
    const [resource, resources] = await Promise.all(
      [['resource'], ['resources', 'status']].map((args) =>
        execFileAsync(process.execPath, [entry, ...args], { timeout: 20_000 }).then(
          () => null,
          (error: { code: number; stdout: string; stderr: string }) => ({
            code: error.code,
            output: `${error.stdout}${error.stderr}`,
          }),
        ),
      ),
    );
    expect(resource).toEqual({
      code: 1,
      output: expect.stringContaining('Usage: noemata resource <list | plan'),
    });
    expect(resources).toEqual({
      code: 1,
      output: expect.stringContaining('Unknown command: resources'),
    });
  }, 30_000);

  it('runs registered commands for the project that --project names', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cli-registry-'));
    const project = join(root, 'project');
    try {
      await mkdir(join(project, '@frames'), { recursive: true });
      await writeFile(join(project, 'noemata.json'), '{}');
      await writeFile(
        join(project, '@frames', 'alerts.workflows.json'),
        JSON.stringify({
          workflows: {
            slow: {
              title: 'Slow requests',
              enabled: true,
              schedule: false,
              execute: { steps: [{ '@expr/from_rows': [{ id: 1 }] }] },
            },
          },
        }),
      );
      const run = (args: string[]) =>
        execFileAsync(process.execPath, [entry, ...args], { cwd: root, timeout: 20_000 }).then(
          ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
          (error: { code: number; stdout: string; stderr: string }) => ({
            code: error.code,
            stdout: error.stdout,
            stderr: error.stderr,
          }),
        );
      const [listed, silent, connectors, missing, group, legacy] = await Promise.all([
        run(['workflow', 'list', '--project', project]),
        run(['workflow', 'list', '-p', project, '--silent']),
        run(['--project', project, 'connector', 'list']),
        run(['workflow', 'list']),
        run(['workflow']),
        run(['connector', 'test']),
      ]);
      expect(silent).toEqual(listed);
      expect({ listed, connectors, missing, group, legacy }).toEqual({
        listed: {
          code: 0,
          stdout: 'enabled  @frames/alerts.workflows.json#slow  Slow requests\nFound 1 workflow.\n',
          stderr: '',
        },
        connectors: { code: 0, stdout: 'Found 0 connectors.\n', stderr: '' },
        missing: {
          code: 1,
          stdout: '',
          stderr: 'No Noemata project found here. Run `noemata init` to create one.\n',
        },
        group: {
          code: 1,
          stdout: '',
          stderr: expect.stringContaining(
            '  workflow list     List the workflows in the workspace.',
          ),
        },
        legacy: {
          code: 1,
          stdout: expect.stringContaining('Usage: noemata connector <list | test'),
          stderr: expect.any(String),
        },
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);

  it('prints compose help and rejects unknown compose commands', async () => {
    const { stdout } = await execFileAsync(process.execPath, [entry, 'compose']);
    expect(stdout).toContain('Usage: noemata compose <command>');
    await expect(execFileAsync(process.execPath, [entry, 'compose', 'down'])).rejects.toMatchObject(
      { code: 1, stderr: expect.stringContaining('Unknown compose command: down') },
    );
  });
});
