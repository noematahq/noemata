import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { ROOT_DIR } from '@noemata/workspace/constants.ts';

/**
 * Starts a development project under `projects/` with `noemata compose up --dev`.
 * Runs `noemata integration watch` beside `compose up` unless
 * `--no-integration-watch` is set:
 *
 *   node ./apps/dev-cli/src/dev_project.ts <project> [--no-integration-watch] [compose up flags]
 *
 * The watcher installs enabled integrations and reinstalls them when a frame
 * pack or skill file changes. It stops when `compose up` exits.
 * `--no-integration-watch` skips the watcher and leaves integration files on disk
 * unchanged.
 *
 * With `--yes`, a checkout whose `.env` lacks the server encryption key, such
 * as a new worktree, runs `noemata init --yes` before starting the project.
 * Without `--yes`, `compose up` exits and names `noemata init`. The
 * `projects/dev-remote` project uses the demo deployment and is not initialized
 * unattended.
 *
 * In a linked worktree, each command receives `--no-external-edits` to keep
 * integration writes out of host configuration such as `~/.claude/settings.json`.
 */
const ENCRYPTION_SERVER_KEY = 'NOEMATA_ENCRYPTION_SERVER_KEY';
const CLI = path.join(ROOT_DIR, 'apps', 'noemata-cli', 'src', 'main.ts');

const NO_INTEGRATION_WATCH = '--no-integration-watch';

const [name, ...args] = process.argv.slice(2);
if (name === undefined) {
  process.stderr.write(
    `Usage: dev_project.ts <project> [${NO_INTEGRATION_WATCH}] [compose up flags]\n`,
  );
  process.exit(1);
}
const watchIntegrations = !args.includes(NO_INTEGRATION_WATCH);
const flags = args.filter((arg) => arg !== NO_INTEGRATION_WATCH);
const projectDir = path.join(ROOT_DIR, 'projects', name);

function isLinkedWorktree(): boolean {
  const gitPath = (flag: string) =>
    spawnSync('git', ['rev-parse', '--path-format=absolute', flag], {
      cwd: ROOT_DIR,
      encoding: 'utf-8',
    }).stdout.trim();
  return gitPath('--git-dir') !== gitPath('--git-common-dir');
}

function hasEncryptionKey(): boolean {
  if (process.env[ENCRYPTION_SERVER_KEY] !== undefined) {
    return true;
  }
  const envFile = path.join(projectDir, '.env');
  return (
    fs.existsSync(envFile) && ENCRYPTION_SERVER_KEY in parseEnv(fs.readFileSync(envFile, 'utf-8'))
  );
}

const scope = isLinkedWorktree() ? ['--no-external-edits'] : [];

function runCLI(...command: string[]): ChildProcess {
  return spawn(process.execPath, [CLI, ...command, '--project', projectDir, ...scope], {
    stdio: 'inherit',
  });
}

if (flags.includes('--yes') && !hasEncryptionKey()) {
  const [code] = await once(runCLI('init', '--yes'), 'exit');
  if (code !== 0) {
    process.exit(code ?? 1);
  }
}

const watch = watchIntegrations ? runCLI('integration', 'watch') : null;
const watchExited = watch === null ? null : once(watch, 'exit');
const up = runCLI('compose', 'up', '--dev', ...flags);
// The terminal delivers Ctrl-C to the whole process group, so every child
// receives it directly. A SIGTERM sent to this process alone is forwarded.
process.on('SIGINT', () => {});
process.on('SIGTERM', () => {
  up.kill('SIGTERM');
  watch?.kill('SIGTERM');
});
const [code, signal] = await once(up, 'exit');
watch?.kill('SIGTERM');
await watchExited;
process.exit(code ?? (signal === null ? 1 : 128));
