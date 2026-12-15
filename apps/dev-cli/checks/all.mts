import { performance } from 'node:perf_hooks';
import { execOpts, rootDir } from './check_context.mts';
import { holdChecksLock, type ChecksLockLease } from './checks_lock.mts';

/**
 * A single check in the `all` pipeline. Tasks form a dependency graph: a task
 * runs as soon as all of its `deps` have succeeded, so independent tasks run
 * concurrently. A task whose dependency failed (or was skipped) is itself
 * skipped, mirroring the short-circuit behaviour of the old `&&` chain.
 */
type Task = {
  name: string;
  description: string;
  command: string;
  args: string[];
  deps: string[];
};

type Outcome = 'passed' | 'failed' | 'skipped';

type Result = {
  name: string;
  outcome: Outcome;
  durationMs: number;
  exitCode: number | null;
  /** Combined stdout+stderr, only retained so we can replay failures. */
  output: string;
  /** Names of dependencies that prevented this task from running. */
  blockedBy: string[];
};

const checkOnly = process.argv.includes('--check');
const verbose = process.argv.includes('--verbose');
/** `--all-files` and `--base=<ref>` choose the files that ESLint and Prettier cover. */
const fileScopeArgs = process.argv.filter(
  (arg) => arg === '--all-files' || arg.startsWith('--base='),
);
const fixArgs = [...(checkOnly ? [] : ['--fix']), ...fileScopeArgs];

/**
 * The pipeline. In fix mode the mutating fixers run before `prettier`, which
 * formats their output last: `gen:schema` → `lint` → `prettier`, plus
 * `gen:skill-docs` (which rewrites the noemata-overview skill Markdown) feeding
 * into `prettier` alongside `lint`. They rewrite source files, and racing two
 * writers over the same files corrupts them; `type` waits for the chain so it
 * type-checks the final source and never reads a file mid-rewrite. `type`
 * additionally waits on `gen:types`, which regenerates Chakra's token/recipe
 * typings into `node_modules` so the build validates against the real design
 * tokens (e.g. `colorPalette="brand"`, `layerStyle="interactive"`).
 *
 * `integrations` sits between them: it installs each development project's frame
 * packs and skills from source into gitignored locations (including the
 * `.agents/skills/noemata-*` and `.claude/skills/noemata-*` copies at the git root), so it runs after
 * `gen:skill-docs` rewrites that source.
 *
 * In `--check` mode every task is read-only — `gen:schema` and `gen:skill-docs`
 * only detect drift, `integrations` is a no-op (it has no read-only mode), and
 * `lint`/`prettier`/`type` only report — so the graph is flat and all tasks run
 * concurrently. `license` touches only the dependency tree, so it runs
 * concurrently in either mode.
 *
 * `apps/website` is not checked here. It sets `"tsProjectReferences": false`
 * (`tsc` cannot resolve Astro's `astro:*` virtual modules), and `astro check`
 * has no incremental mode, so it re-checked the whole site on every run — 4.2s
 * on the critical path, since it waits on `prettier` in fix mode. Run
 * `pnpm --filter @noemata/website check` to type-check the site.
 */
const tasks: Task[] = [
  {
    name: 'dependencies',
    description: 'Verify production dependencies and non-import task inputs',
    command: 'node',
    args: ['./apps/dev-cli/checks/dependencies_check.mts'],
    deps: checkOnly ? [] : ['prettier'],
  },
  {
    name: 'gen:schema',
    description: checkOnly
      ? 'Verify generated schemas are up to date'
      : 'Regenerate JSON schemas from specs',
    command: 'pnpm',
    args: ['--filter=@noemata/dev-cli', 'gen:schema', ...(checkOnly ? ['--check'] : [])],
    deps: [],
  },
  {
    name: 'schema-versions',
    description: checkOnly
      ? 'Verify the schema version snapshots match the authored-file schemas'
      : 'Sync the schema version snapshots with the authored-file schemas',
    command: 'pnpm',
    args: ['--filter=@noemata/dev-cli', 'schema-versions', ...(checkOnly ? ['--check'] : [])],
    deps: [],
  },
  {
    name: 'sync:ch-pins',
    description: checkOnly
      ? 'Verify ClickHouse version pins match packages/clickhouse-sql/scripts/pin.ts'
      : 'Sync ClickHouse version pins from packages/clickhouse-sql/scripts/pin.ts',
    command: 'node',
    args: ['./apps/dev-cli/checks/sync_ch_pins.mts', ...(checkOnly ? ['--check'] : [])],
    deps: [],
  },
  {
    name: 'gen:skill-docs',
    description: checkOnly
      ? 'Verify the skill docs hierarchy is up to date'
      : 'Regenerate the noemata-overview docs hierarchy',
    command: 'pnpm',
    args: ['--filter=@noemata/dev-cli', 'gen:skill-docs', ...(checkOnly ? ['--check'] : [])],
    deps: [],
  },
  {
    name: 'lint',
    description: checkOnly ? 'ESLint' : 'ESLint (autofix)',
    command: 'node',
    args: ['./apps/dev-cli/checks/lint_check.mts', ...fixArgs],
    deps: checkOnly ? [] : ['gen:schema'],
  },
  {
    name: 'integrations',
    description: checkOnly
      ? 'Install integrations into the development projects (skipped — writes)'
      : 'Install integration content and validate tracked frames in development projects except dev-remote',
    command: 'node',
    args: ['./apps/dev-cli/checks/integrations_check.mts', ...(checkOnly ? ['--check'] : [])],
    // Installs the skill packs from their source, so it must follow the
    // generator that rewrites that source. A no-op in `--check` mode.
    deps: checkOnly ? [] : ['gen:skill-docs'],
  },
  {
    name: 'prettier',
    description: checkOnly ? 'Prettier (check)' : 'Prettier (autofix)',
    command: 'node',
    args: ['./apps/dev-cli/checks/prettier_check.mts', ...fixArgs],
    // `gen:skill-docs` rewrites the skill Markdown Prettier formats (the
    // installed copies are gitignored, so Prettier's default ignore
    // skips them); wait for the writers so Prettier never races one.
    deps: checkOnly ? [] : ['lint', 'gen:skill-docs', 'integrations'],
  },
  {
    name: 'gen:types',
    description: 'Generate Chakra system typings (tokens, recipes, conditions)',
    command: 'pnpm',
    args: ['--filter=@noemata/ui', 'gen:types'],
    deps: [],
  },
  {
    name: 'type',
    description: 'TypeScript project build (tsc -b)',
    command: 'node',
    args: ['./apps/dev-cli/checks/type_check.mts'],
    deps: checkOnly ? ['gen:types'] : ['prettier', 'gen:types'],
  },
  {
    name: 'license',
    description: 'Third-party license allowlist (production dependencies)',
    command: 'node',
    args: ['./apps/dev-cli/checks/license_check.mts', '--prod'],
    deps: [],
  },
];

function formatDuration(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

/** Runs one task, capturing combined output. Never rejects. */
function runTask(task: Task, lease: ChecksLockLease): Promise<Result> {
  const start = performance.now();
  return new Promise<Result>((resolve) => {
    const child = lease.spawn(task.command, task.args, {
      cwd: rootDir,
      env: execOpts.env,
      stdio: 'pipe',
    });

    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => chunks.push(chunk));

    const finish = (exitCode: number | null) => {
      resolve({
        name: task.name,
        outcome: exitCode === 0 ? 'passed' : 'failed',
        durationMs: performance.now() - start,
        exitCode,
        output: Buffer.concat(chunks).toString('utf8').trimEnd(),
        blockedBy: [],
      });
    };

    child.on('error', (error) => {
      chunks.push(Buffer.from(`Failed to spawn '${task.command}': ${error.message}\n`));
      finish(1);
    });
    child.on('close', (code) => finish(code));
  });
}

/**
 * Schedules every task, starting each one the moment its dependencies have
 * passed. Returns results in the declared task order for stable reporting.
 */
async function runAll(lease: ChecksLockLease): Promise<Result[]> {
  const results = new Map<string, Result>();
  const pending = new Map<string, Promise<Result>>();

  const schedule = (task: Task): Promise<Result> => {
    const existing = pending.get(task.name);
    if (existing !== undefined) {
      return existing;
    }

    const promise = (async (): Promise<Result> => {
      const depTasks = task.deps.map((dep) => {
        const depTask = tasks.find((t) => t.name === dep);
        if (depTask === undefined) {
          throw new Error(`Task '${task.name}' depends on unknown task '${dep}'`);
        }
        return depTask;
      });
      const depResults = await Promise.all(depTasks.map(schedule));

      const blockedBy = depResults.filter((dep) => dep.outcome !== 'passed').map((dep) => dep.name);

      if (blockedBy.length > 0) {
        process.stdout.write(`⏭  ${task.name} skipped (blocked by ${blockedBy.join(', ')})\n`);
        return {
          name: task.name,
          outcome: 'skipped' as const,
          durationMs: 0,
          exitCode: null,
          output: '',
          blockedBy,
        };
      }

      process.stdout.write(`▶  ${task.name} — ${task.description}\n`);
      const result = await runTask(task, lease);
      const mark = result.outcome === 'passed' ? '✔' : '✘';
      process.stdout.write(
        `${mark}  ${task.name} ${result.outcome} in ${formatDuration(result.durationMs)}\n`,
      );
      return result;
    })();

    pending.set(task.name, promise);
    return promise;
  };

  await Promise.all(tasks.map(async (task) => results.set(task.name, await schedule(task))));
  return tasks.map((task) => {
    const result = results.get(task.name);
    if (result === undefined) {
      throw new Error(`Missing result for task '${task.name}'`);
    }
    return result;
  });
}

function report(results: Result[], totalMs: number): void {
  const failed = results.filter((r) => r.outcome === 'failed');

  for (const result of results) {
    const shouldPrint = result.outcome === 'failed' || (verbose && result.output.length > 0);
    if (shouldPrint) {
      const banner = result.outcome === 'failed' ? 'FAIL' : 'output';
      process.stdout.write(`\n${'━'.repeat(72)}\n`);
      process.stdout.write(`${banner}: ${result.name} (exit ${result.exitCode})\n`);
      process.stdout.write(`${'━'.repeat(72)}\n`);
      process.stdout.write(`${result.output || '(no output)'}\n`);
    }
  }

  process.stdout.write(`\n${'═'.repeat(72)}\n`);
  process.stdout.write(`Summary  (total ${formatDuration(totalMs)})\n`);
  process.stdout.write(`${'═'.repeat(72)}\n`);
  for (const result of results) {
    const label =
      result.outcome === 'passed' ? 'PASS' : result.outcome === 'failed' ? 'FAIL' : 'SKIP';
    const duration = result.outcome === 'skipped' ? '   -  ' : formatDuration(result.durationMs);
    process.stdout.write(`${label}  ${result.name.padEnd(14)} ${duration.padStart(7)}\n`);
  }

  const counts = {
    passed: results.filter((r) => r.outcome === 'passed').length,
    failed: failed.length,
    skipped: results.filter((r) => r.outcome === 'skipped').length,
  };
  process.stdout.write(
    `\n${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped\n`,
  );
}

const lease = await holdChecksLock(checkOnly ? 'pnpm all --check' : 'pnpm all');

const overallStart = performance.now();
const results = await runAll(lease);
report(results, performance.now() - overallStart);

if (results.some((r) => r.outcome !== 'passed')) {
  process.exit(1);
}
