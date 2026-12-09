import { execFile } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { affectedTestFileSelector, changedFiles, describeFullRun } from './affected_test_files.mts';
import { rootDir } from './check_context.mts';
import { holdChecksLock, type ChecksLockLease } from './checks_lock.mts';
import { withTelemetryReporter } from './telemetry_reporter.mts';

/**
 * `pnpm test:run` wrapper. Runs the unit suite and tees the combined
 * stdout/stderr to a deterministic, gitignored log file so agents (and humans)
 * always have a full, grep-able transcript at a known path — no need to
 * remember to redirect output to a temp file. Any extra args (path filters,
 * `--reporter=…`, etc.) are forwarded to vitest verbatim.
 *
 * The default full run is split into two passes so the flake-prone real-fs /
 * timing projects never compete with the parallel bulk (see vitest.projects.ts):
 *   1. vitest.parallel.config.ts — every project except the isolated ones, at
 *      75% workers.
 *   2. vitest.isolated.config.ts — the isolated projects alone, with file
 *      parallelism off, so they execute serially on an otherwise-idle machine.
 * A targeted invocation (positional filter, or an explicit `-c`/`--project`)
 * opts out of the split and runs as a single pass, forwarding args verbatim.
 *
 * `--changed` or `--changed=<ref>` selects affected tests on a full run.
 * {@link affectedTestFileSelector} resolves the test files. Each pass runs
 * those files by path. Vitest's built-in `--changed` transforms every module
 * once per project to select the same files. That took about 12 seconds in
 * this repository. The runner skips a pass when no file is affected.
 *
 * stdio is piped rather than inherited, so vitest sees a non-TTY and emits
 * plain (ANSI-free) text to both the terminal and the log.
 */
const logDir = path.join(rootDir, 'test-output');
mkdirSync(logDir, { recursive: true });
const logPath = path.join(logDir, 'test-run.log');
const logStream = createWriteStream(logPath);

const binDir = path.join(rootDir, 'node_modules', '.bin');
const env = { ...process.env, PATH: `${binDir}:${process.env.PATH}` };

const forwarded = process.argv.slice(2);
const hasExplicitConfig = forwarded.some(
  (arg) =>
    arg === '-c' || arg === '--config' || arg.startsWith('--config=') || arg.startsWith('-c='),
);

// A positional (non-flag) arg is a path/name filter; an explicit `-c`/`--config`
// or `--project` means the caller is already scoping the run. In either case the
// two-pass split doesn't apply — run exactly what was asked, as one pass.
const isTargetedRun =
  hasExplicitConfig ||
  forwarded.some(
    (arg) => !arg.startsWith('-') || arg === '--project' || arg.startsWith('--project='),
  );

type Pass = { label: string; args: string[] };

/** One pass of the split run: its config and the flags that set its parallelism. */
type SplitPass = { label: string; config: string; flags: string[] };

const SPLIT_PASSES: SplitPass[] = [
  { label: 'parallel projects', config: 'vitest.parallel.config.ts', flags: ['--maxWorkers=75%'] },
  {
    label: 'isolated projects',
    config: 'vitest.isolated.config.ts',
    flags: ['--no-file-parallelism'],
  },
];

/** `--changed` or `--changed=<ref>` argument consumed by this wrapper. */
const changedArg = isTargetedRun
  ? undefined
  : forwarded.find((arg) => arg === '--changed' || arg.startsWith('--changed='));
/** The `<ref>` of `--changed=<ref>`. A bare `--changed` compares with `HEAD`: the uncommitted files. */
const changedBase = changedArg?.includes('=') ? changedArg.slice('--changed='.length) : 'HEAD';
const vitestArgs = withTelemetryReporter(forwarded.filter((arg) => arg !== changedArg));

function splitPass({ label, config, flags }: SplitPass, files: readonly string[] = []): Pass {
  return { label, args: ['run', '-c', config, ...flags, ...vitestArgs, ...files] };
}

const everyPass = SPLIT_PASSES.map((pass) => splitPass(pass));

/** Lists the absolute test-file paths in a Vitest config. */
async function listTestFiles(config: string): Promise<string[]> {
  const { stdout } = await promisify(execFile)(
    'vitest',
    ['list', '--filesOnly', '--json', '-c', config],
    { cwd: rootDir, env, maxBuffer: 64 * 1024 * 1024 },
  );
  const listed = JSON.parse(stdout) as { file: string }[];
  return [...new Set(listed.map(({ file }) => file))];
}

/**
 * Returns passes for tests affected since `base`, uncommitted changes
 * included. Returns no passes when no test file is affected.
 */
async function affectedPasses(base: string): Promise<Pass[]> {
  const changed = changedFiles(base);
  if (changed === undefined) {
    writeBanner('\nRunning every unit test: git could not list the changed files.\n');
    return everyPass;
  }
  if (changed.length === 0) {
    writeBanner('\nNo unit test runs: no file changed.\n');
    return [];
  }
  const filesByPass = await Promise.all(SPLIT_PASSES.map(({ config }) => listTestFiles(config)));
  const testFiles = filesByPass.flat();
  const affected = affectedTestFileSelector(testFiles)(changed);
  if ('all' in affected) {
    const reason = describeFullRun(affected.all);
    writeBanner(`\nRunning every unit test: ${reason}.\n`);
    return everyPass;
  }
  const selected = new Set(affected.files);
  writeBanner(
    `\n${selected.size} of ${testFiles.length} test files are affected by ` +
      `${changed.length} changed ${changed.length === 1 ? 'file' : 'files'}.\n`,
  );
  return SPLIT_PASSES.flatMap((pass, index) => {
    const files = filesByPass[index]!.filter((file) => selected.has(file));
    return files.length === 0 ? [] : [splitPass(pass, files)];
  });
}

/** Emits a banner to both streams so a split run's passes are legible in the log. */
function writeBanner(text: string): void {
  process.stdout.write(text);
  logStream.write(text);
}

/** Runs one vitest pass to completion, teeing its output. Resolves its exit code. */
function runPass(pass: Pass, lease: ChecksLockLease): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const child = lease.spawn('vitest', pass.args, { cwd: rootDir, env, stdio: 'pipe' });

    child.stdout.on('data', (chunk: Buffer) => {
      process.stdout.write(chunk);
      logStream.write(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      process.stderr.write(chunk);
      logStream.write(chunk);
    });

    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? 1));
  });
}

const relLogPath = path.relative(rootDir, logPath);

let passes: Pass[];
if (isTargetedRun) {
  passes = [
    {
      label: 'tests',
      args: [
        'run',
        ...(hasExplicitConfig ? [] : ['-c', 'vitest.config.ts']),
        '--maxWorkers=75%',
        ...withTelemetryReporter(forwarded),
      ],
    },
  ];
} else if (changedArg === undefined) {
  passes = everyPass;
} else {
  passes = await affectedPasses(changedBase);
}

try {
  let exitCode = 0;
  if (passes.length > 0) {
    const lease = await holdChecksLock('pnpm test:run');
    for (const pass of passes) {
      if (!isTargetedRun) {
        writeBanner(`\n▶  ${pass.label}\n`);
      }
      const code = await runPass(pass, lease);
      // Run every pass even after a failure so the log captures all failures in
      // one transcript; exit non-zero if any pass failed.
      if (code !== 0) {
        exitCode = code;
      }
    }
  }
  logStream.end(() => {
    process.stdout.write(`\nFull test log written to ${relLogPath}\n`);
    process.exit(exitCode);
  });
} catch (error) {
  logStream.end();
  throw error;
}
