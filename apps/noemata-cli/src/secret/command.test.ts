import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest';
import * as clack from '@clack/prompts';
import { run } from '@noemata/app-bootstrap/run.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { resolveProject } from '../project/resolve_project.ts';
import type * as ResolveProjectModule from '../project/resolve_project.ts';
import { writeNoemataConfig } from '../services/noemata/write_config.ts';
import { getProjectPaths } from '../project/project_paths.ts';
import { resolveRegisteredCommand } from '../commands/registered_commands.ts';
import { runSecretCommand } from './command.ts';

vi.mock('@noemata/app-bootstrap/run.ts', () => ({ run: vi.fn() }));
vi.mock('../project/resolve_project.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ResolveProjectModule>()),
  resolveProject: vi.fn(),
}));
vi.mock('@clack/prompts', () => ({
  log: { info: vi.fn(), success: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
let root: string;
let project: Project;
const path = '@frames/slack.secret.json';
beforeEach(async () => {
  vi.clearAllMocks();
  root = await mkdtemp(join(tmpdir(), 'noemata-secret-command-'));
  project = {
    dir: root,
    name: basename(root),
    config: { db: { clickhouse: { binary: {} } }, fs: { local: {} } },
    local: {},
    worktreeName: null,
  };
  await writeNoemataConfig(getProjectPaths(project), project.config, null);
  // The command registry finds the project by its noemata.json.
  await writeFile(join(root, 'noemata.json'), JSON.stringify(project.config));
  vi.mocked(resolveProject).mockResolvedValue(project);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
async function command(positionals: string[], values: Record<string, string | boolean> = {}) {
  (run as Mock).mockImplementation(async (fn) =>
    fn({ args: { positionals, values }, logger: SILENT_LOGGER }),
  );
  await runSecretCommand();
}
/** Runs `noemata secret list` through the command registry and returns its exit code and output. */
async function list(): Promise<{ code: number; stdout: string; stderr: string }> {
  const registered = resolveRegisteredCommand(['secret', 'list', '--project', root], root);
  if (registered === null) {
    throw new Error('secret list is not registered');
  }
  let stdout = '';
  let stderr = '';
  const lifetime = new AbortController();
  try {
    const code = await registered.run(
      {
        stdin: new PassThrough(),
        stdout: new Writable({
          write(chunk: Buffer, _encoding, done) {
            stdout += chunk.toString();
            done();
          },
        }),
        stderr: new Writable({
          write(chunk: Buffer, _encoding, done) {
            stderr += chunk.toString();
            done();
          },
        }),
      },
      lifetime.signal,
      SILENT_LOGGER,
    );
    return { code, stdout, stderr };
  } finally {
    lifetime.abort();
  }
}
/** The managed revision that the declaration at `selected` selects. */
async function selectedRevision(selected: string): Promise<string> {
  const declaration: { source: { managed: { revision: string } } } = JSON.parse(
    await readFile(join(root, selected), 'utf8'),
  );
  return declaration.source.managed.revision;
}
function output() {
  return JSON.stringify(
    [clack.log.info, clack.log.success, clack.log.warn, clack.log.error].flatMap(
      (fn) => vi.mocked(fn).mock.calls,
    ),
  );
}
it('imports, rotates, lists, and deletes both scopes without database access or leaking input', async () => {
  const input = join(root, 'input.txt');
  await writeFile(input, 'private-token\n', { mode: 0o600 });
  const selectedRevisions: string[] = [];
  for (const selected of ['@frames/.local/slack.secret.json', path]) {
    await command(['set', selected], { file: input, trim: true });
    const first = await selectedRevision(selected);
    await command(['set', selected], { file: input, trim: true });
    const second = await selectedRevision(selected);
    await command(['status', selected]);
    await command(['delete', selected], { yes: true, revision: first });
    await command(['status', selected], { revision: first });
    expect(output()).toContain(`revision ${first}: deleted`);
    expect(second).not.toBe(first);
    selectedRevisions.push(second);
  }
  const [local, shared] = selectedRevisions;
  const listed = await list();
  expect(listed).toEqual({
    code: 0,
    stdout: [
      `@frames/.local/slack.secret.json (local), revision ${local}: available.`,
      `@frames/slack.secret.json (shared), revision ${shared}: available.`,
      'Found 2 secrets.',
      '',
    ].join('\n'),
    stderr: '',
  });
  expect(output() + listed.stdout).not.toContain('private-token');
});
it('refuses --revision for set', async () => {
  await expect(command(['set', path], { revision: 'r1' })).rejects.toBeInstanceOf(
    GracefulExitError,
  );
  expect(resolveProject).not.toHaveBeenCalled();
});
it('rejects positional credential literals without echoing them', async () => {
  await expect(command(['set', path, 'do-not-print-me'])).rejects.toBeInstanceOf(GracefulExitError);
  expect(output()).not.toContain('do-not-print-me');
  expect(resolveProject).not.toHaveBeenCalled();
});
it('refuses conflicting input flags before touching the project', async () => {
  await expect(command(['set', path], { file: '/input', stdin: true })).rejects.toBeInstanceOf(
    GracefulExitError,
  );
  expect(resolveProject).not.toHaveBeenCalled();
});
it('deletes an orphan revision without needing a declaration', async () => {
  const input = join(root, 'input.txt');
  await writeFile(input, 'private-token');
  await command(['set', path], { file: input });
  const revision = await selectedRevision(path);
  await rm(join(root, path));
  await command(['delete', path], { revision, yes: true });
  await command(['status', path], { revision });
  expect(output()).toContain(`revision ${revision}: deleted`);
});

it('can inspect and delete a revision even when its declaration is malformed', async () => {
  const input = join(root, 'input.txt');
  await writeFile(input, 'private-token');
  await command(['set', path], { file: input });
  const revision = await selectedRevision(path);
  await writeFile(join(root, path), '{invalid-secret-material');
  await command(['status', path], { revision });
  await command(['delete', path], { revision, yes: true });
  expect(output()).not.toContain('invalid-secret-material');
  expect(output()).toContain('Deleted');
});
