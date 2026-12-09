import { execFile } from 'node:child_process';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  affectedTestFileSelector,
  changedFiles,
  describeFullRun,
  integrationSetupModules,
} from './affected_test_files.mts';
import { holdChecksLock } from './checks_lock.mts';
import { rootDir } from './git_state.mts';
import { withTelemetryReporter } from './telemetry_reporter.mts';

/**
 * Runs the integration suite: `vitest run -c vitest.integration.config.ts`
 * with the forwarded arguments, under the checks lock.
 *
 * `--changed=<ref>` selects integration tests affected since `<ref>` and
 * includes uncommitted changes. Bare `--changed` selects tests affected by
 * uncommitted changes. A change to a project's `globalSetup` or `setupFiles`
 * module selects every integration test in that project. Vitest loads those
 * modules without test files importing them.
 */
const CONFIG = 'vitest.integration.config.ts';
// By path: `node` starts this script without `node_modules/.bin` on `PATH`.
const VITEST = path.join(rootDir, 'node_modules', '.bin', 'vitest');

const forwarded = process.argv.slice(2);
const changedArg = forwarded.find((arg) => arg === '--changed' || arg.startsWith('--changed='));
const changedBase = changedArg?.includes('=') ? changedArg.slice('--changed='.length) : 'HEAD';
const vitestArgs = withTelemetryReporter(forwarded.filter((arg) => arg !== changedArg));
/** The arguments that choose projects, which `vitest list` needs as well. */
const projectArgs = vitestArgs.flatMap((arg, index) =>
  arg === '--project' ? [arg, vitestArgs[index + 1]!] : arg.startsWith('--project=') ? [arg] : [],
);

function writeBanner(text: string): void {
  process.stdout.write(`\n${text}\n\n`);
}

/** Lists absolute test-file paths selected by the forwarded project arguments. */
async function listTestFiles(): Promise<string[]> {
  const { stdout } = await promisify(execFile)(
    VITEST,
    ['list', '--filesOnly', '--json', '-c', CONFIG, ...projectArgs],
    { cwd: rootDir, maxBuffer: 64 * 1024 * 1024 },
  );
  const listed = JSON.parse(stdout) as { file: string }[];
  return [...new Set(listed.map(({ file }) => file))];
}

/**
 * Returns affected test-file paths. Returns `undefined` when every file must
 * run, or an empty array when no test file is affected.
 */
async function affectedTestFiles(base: string): Promise<string[] | undefined> {
  const changed = changedFiles(base);
  if (changed === undefined) {
    writeBanner('Running every integration test: git could not list the changed files.');
    return undefined;
  }
  if (changed.length === 0) {
    writeBanner('No integration test runs: no file changed.');
    return [];
  }
  const testFiles = await listTestFiles();
  const setup = await integrationSetupModules(testFiles);
  const affected = affectedTestFileSelector([...testFiles, ...setup])(changed);
  if ('all' in affected) {
    writeBanner(`Running every integration test: ${describeFullRun(affected.all)}.`);
    return undefined;
  }
  const affectedSetup = affected.files.find((file) => setup.includes(file));
  if (affectedSetup !== undefined) {
    writeBanner(
      `Running every integration test: the changes affect the setup module ${path.relative(rootDir, affectedSetup)}.`,
    );
    return undefined;
  }
  writeBanner(
    `${affected.files.length} of ${testFiles.length} integration test files are affected by ` +
      `${changed.length} changed ${changed.length === 1 ? 'file' : 'files'}.`,
  );
  return affected.files;
}

const files = changedArg === undefined ? undefined : await affectedTestFiles(changedBase);
if (files?.length === 0) {
  process.exit(0);
}
/**
 * The chDB `max_threads` for a run of `files`: the cores divided among the
 * workers, of which there are at most as many as files. `undefined` keeps the
 * environment's value or the default of vitest.integration_parallelism.ts.
 */
function chDBMaxThreads(files: string[] | undefined): string | undefined {
  if (files === undefined || process.env.NOEMATA_CHDB_MAX_THREADS !== undefined) {
    return undefined;
  }
  return String(Math.max(1, Math.floor(availableParallelism() / files.length)));
}

const lease = await holdChecksLock('pnpm test:integration');
const maxThreads = chDBMaxThreads(files);
const child = lease.spawn(VITEST, ['run', '-c', CONFIG, ...vitestArgs, ...(files ?? [])], {
  cwd: rootDir,
  env:
    maxThreads === undefined
      ? process.env
      : { ...process.env, NOEMATA_CHDB_MAX_THREADS: maxThreads },
  stdio: 'inherit',
});
child.on('error', (error) => {
  throw error;
});
child.on('close', (code, signal) => {
  process.exit(code ?? (signal === null ? 1 : 128));
});
