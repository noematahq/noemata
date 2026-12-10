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
 * With `--yes`, `projects/dev-ws` upgrades the checkout's scratch deployment
 * when its head uses a schema version below the newest this build serves. It
 * runs `noemata upgrade --dry-run` and then `noemata upgrade`, both with `--yes
 * --confirm-workflows-stopped`, and stops when either fails. The upgrade runs
 * only when `print_scratch_upgrade_status.ts` reports the deployment as this
 * checkout's scratch deployment, with workflows disabled and no server running.
 *
 * In a linked worktree, each command receives `--no-external-edits` to keep
 * integration writes out of host configuration such as `~/.claude/settings.json`.
 */
const ENCRYPTION_SERVER_KEY = 'NOEMATA_ENCRYPTION_SERVER_KEY';
const CLI = path.join(ROOT_DIR, 'apps', 'noemata-cli', 'src', 'main.ts');
const SCRATCH_UPGRADE_STATUS = path.join(
  ROOT_DIR,
  'apps',
  'noemata-cli',
  'src',
  'worktree',
  'print_scratch_upgrade_status.ts',
);
const SCRATCH_PROJECT = 'dev-ws';

/** The JSON line `print_scratch_upgrade_status.ts` prints (`ScratchUpgradeStatus`). */
type ScratchUpgradeStatus =
  | { outdated: { deployment: string; schema_version: number; served: number } }
  | { refused: { deployment: string; schema_version: number; reason: string } }
  | { current: {} };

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

/** Runs a CLI command on the project with inherited output, and exits when it fails. */
async function runOrExit(...command: string[]): Promise<void> {
  const child = spawn(process.execPath, [CLI, ...command, '--project', projectDir], {
    stdio: 'inherit',
  });
  const [code] = await once(child, 'exit');
  if (code !== 0) {
    process.exit(code ?? 1);
  }
}

/** Upgrades the scratch deployment of `projects/dev-ws` when it is behind this build. */
async function upgradeScratchDeployment(): Promise<void> {
  const reader = spawn(process.execPath, [SCRATCH_UPGRADE_STATUS, '--project', projectDir], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let output = '';
  reader.stdout.setEncoding('utf-8').on('data', (chunk: string) => {
    output += chunk;
  });
  const [code] = await once(reader, 'exit');
  if (code !== 0) {
    process.exit(code ?? 1);
  }
  const status = JSON.parse(output) as ScratchUpgradeStatus;
  if ('current' in status) {
    return;
  }
  if ('refused' in status) {
    const { deployment, schema_version, reason } = status.refused;
    process.stderr.write(
      `The deployment ${deployment} uses schema version ${schema_version}, and ${SCRATCH_PROJECT} does not upgrade it unattended. ${reason}\n`,
    );
    return;
  }
  const { deployment, schema_version, served } = status.outdated;
  process.stdout.write(
    `Upgrading the scratch deployment ${deployment} from schema version ${schema_version} to ${served}.\n`,
  );
  await runOrExit('upgrade', '--dry-run', '--yes', '--confirm-workflows-stopped');
  await runOrExit('upgrade', '--yes', '--confirm-workflows-stopped');
  process.stdout.write(
    `Upgraded the scratch deployment ${deployment} from schema version ${schema_version} to ${served}.\n`,
  );
}

if (flags.includes('--yes') && !hasEncryptionKey()) {
  await runOrExit('init', '--yes', ...scope);
}

if (name === SCRATCH_PROJECT && flags.includes('--yes')) {
  await upgradeScratchDeployment();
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
