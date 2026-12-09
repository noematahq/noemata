import path from 'node:path';
import { configDefaults } from 'vitest/config';
import workspaceInputs from './workspace_inputs.json' with { type: 'json' };
import { WorkerReuseSequencer } from './vitest.sequencer.ts';

/**
 * Single source of truth for how the unit suite is partitioned across the
 * two-pass `pnpm test:run` (see apps/dev-cli/checks/test_run.mts).
 *
 * The isolated projects own real-filesystem / timing-sensitive tests (an
 * `@parcel/watcher` FSEvents backend, spawned processes) that flake when the
 * whole suite saturates the machine in parallel: native event-delivery latency
 * and event-loop contention grow past the tests' settle windows. The wrapper
 * runs these in a second, serial pass with nothing else executing, so they see
 * an idle machine.
 *
 * Three configs consume this:
 * - vitest.config.ts          → {@link BASE_PROJECT_GLOBS} (the complete suite;
 *                               used by `pnpm test` watch and any direct run).
 * - vitest.parallel.config.ts → {@link PARALLEL_PROJECT_GLOBS} (pass 1: the
 *                               suite with the isolated projects negated out).
 * - vitest.isolated.config.ts → {@link ISOLATED_PROJECT_GLOBS} (pass 2, serial).
 *
 * {@link BASE_PROJECT_GLOBS} also includes package-specific projects for test
 * files with module mocks. Those projects use `isolate: true`.
 */
export const BASE_PROJECT_GLOBS = [
  'packages/**/vitest.config.ts',
  'apps/**/vitest.config.ts',
  'packages/**/vitest.mocks.config.ts',
  'apps/**/vitest.mocks.config.ts',
];

/** Config-file globs for the isolated projects (negated out of pass 1). */
export const ISOLATED_PROJECT_GLOBS = [
  'packages/watcher/vitest.config.ts',
  'packages/cwd/vitest.config.ts',
  'apps/profiler/vitest.config.ts',
];

/**
 * Pass-1 projects: the full suite with the isolated projects excluded. A `!`
 * entry in a `projects` array negates a match — unlike the `--project` CLI
 * flag, whose multiple negations OR together and so cannot exclude two
 * disjoint projects at once.
 */
export const PARALLEL_PROJECT_GLOBS = [
  ...BASE_PROJECT_GLOBS,
  ...ISOLATED_PROJECT_GLOBS.map((glob) => `!${glob}`),
];

/**
 * Every path Vitest's own `--changed` and watch mode rerun the complete suite
 * for: the `full_run_triggers` of `workspace_inputs.json` plus the files that
 * tests read from disk, which `kind: "test"` tasks declare there. Vitest cannot
 * limit a trigger to some tests. `pnpm test:run --changed` selects the tests
 * itself and reruns only the entry points of the task whose input changed; see
 * apps/dev-cli/checks/affected_test_files.mts.
 */
const FORCE_RERUN_TRIGGER_PATHS = [
  ...workspaceInputs.full_run_triggers,
  ...workspaceInputs.tasks.filter((task) => task.kind === 'test').flatMap((task) => task.inputs),
];

/**
 * {@link FORCE_RERUN_TRIGGER_PATHS} anchored at `rootDir`.
 *
 * Vitest matches these against absolute changed-file paths (`resolve(gitRoot,
 * path)`) using picomatch's defaults, where `**` does not traverse a segment
 * starting with a dot. An unanchored pattern therefore matches nothing in a
 * checkout under `.claude/worktrees/` or `.codex/worktrees/` — every agent
 * worktree in this repository — and `--changed` there selects tests from the
 * import graph alone. Anchoring puts the checkout's own path into the pattern
 * as literal text, leaving only the repository-relative part to be globbed.
 *
 * @public `vitest_projects.test.ts` imports it by computed path.
 */
export function forceRerunTriggersFor(rootDir: string): string[] {
  const posixRoot = rootDir.split(path.sep).join('/').replace(/\/$/, '');
  return FORCE_RERUN_TRIGGER_PATHS.map((pattern) => `${posixRoot}/${pattern}`);
}

export const FORCE_RERUN_TRIGGERS = forceRerunTriggersFor(import.meta.dirname);

/**
 * The global setup for every root config creates and removes the test
 * temporary directory, removes `GIT_*` and `NOEMATA_AGENT_SESSION_ID`, and
 * sets `NODE_COMPILE_CACHE` before workers start. See the setup files listed
 * below for the behavior of each step.
 */
export const GLOBAL_SETUP = [
  'vitest.temp_directory.ts',
  'vitest.git_environment.ts',
  'vitest.agent_environment.ts',
  'vitest.compile_cache.ts',
].map((file) => path.join(import.meta.dirname, file));

/** Turns off the performance hints that Vitest prints after a run, so a passing run prints none. */
export const EXPERIMENTAL_OPTIONS = { diagnostics: false };

/**
 * Orders test files so that the pool reuses its workers and starts the
 * slowest projects first; see vitest.sequencer.ts.
 */
export const SEQUENCE = { sequencer: WorkerReuseSequencer };

/**
 * The reporters of every root config: Vitest's defaults plus
 * `@noemata/vitest-instrumentation`, which exports each run to the collector
 * at `OTEL_EXPORTER_OTLP_ENDPOINT` (default `http://localhost:4318`). A
 * `--reporter` flag replaces these, so the test wrappers add the
 * instrumentation reporter again (`apps/dev-cli/checks/telemetry_reporter.mts`).
 */
export const REPORTERS = [...configDefaults.reporters, '@noemata/vitest-instrumentation'];
