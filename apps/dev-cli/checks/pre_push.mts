import { performance } from 'node:perf_hooks';
import { execOpts, rootDir } from './check_context.mts';
import { holdChecksLock, type ChecksLockLease } from './checks_lock.mts';
import { short } from './git_state.mts';
import {
  chooseRunComparison,
  passedCommits,
  readLedger,
  recordInLedger,
  treeOf,
  usableEntries,
  type Comparison,
} from './pre_push_ledger.mts';
import {
  commitFixups,
  currentBranch,
  DEFAULT_PRE_PUSH_BASE,
  fixupsNeedRerun,
  pathsChangedSince,
  formatStatusEntries,
  headSha,
  isHookInvocation,
  prePushBase,
  resolvePrePushBase,
  statusEntries,
  type StatusEntry,
} from './pre_push_tree.mts';
import { checkPrStateGates } from './pr_state_check.mts';
import { pushVerdict, readPushedBranches } from './pushed_refs.mts';
import { carryStamp, checkQualityGate } from './quality_gates_check.mts';

/**
 * A single pre-push step. Unlike the `all` pipeline these run strictly
 * sequentially: each one is heavy (a full check pass, affected unit tests, the
 * ClickHouse integration suite) and can saturate the machine on its own, so
 * overlapping them would only thrash. Running them one at a time also keeps
 * captured output uninterleaved, which is what makes a failure legible.
 */
type Step = {
  name: string;
  description: string;
  command: string;
  args: string[];
  /** Extra env layered on top of {@link execOpts.env}. */
  env?: Record<string, string>;
  /** The step runs the fixers; the first pass commits its rewrites before the next step. */
  fixes?: boolean;
};

/** What the steps of a pass compare `HEAD` with. */
type PassRefs = {
  /** The `--base` of `all`, which chooses the files ESLint and Prettier check. */
  checks: string;
  /** The `--changed` of the test steps. */
  tests: string;
  /** Completes "Unit tests affected …" for {@link PassRefs.tests}. */
  testsLabel: string;
  /**
   * The `--changed` of the build step: a commit whose snapshot still describes
   * the distributable. `null` builds unconditionally.
   */
  build: string | null;
};

type Result = {
  name: string;
  passed: boolean;
  durationMs: number;
  exitCode: number | null;
  /** Combined stdout+stderr, retained so we can replay a failing step in full. */
  output: string;
};

const changedBase = prePushBase(process.env);
if (resolvePrePushBase(changedBase) === undefined) {
  process.stderr.write(
    `✘  pre-push cannot resolve the affected-test base '${changedBase}'.\n\n` +
      'The unit step cannot list the changed files without it and would run\n' +
      'every test, so the gate stops here instead.\n\n' +
      `Fetch the ref (\`git fetch origin\`), or point NOEMATA_PRE_PUSH_BASE at a\n` +
      'ref this repository has — the parent branch of a stacked change, say.\n',
  );
  process.exit(1);
}

/**
 * Returns the pre-push steps in order: `all`, affected unit tests, affected
 * ClickHouse integration tests against in-process chDB, the distributable
 * build, and the upgrade rehearsal. The build takes about 20 seconds. The
 * rehearsal takes about 75 seconds. Both run last, so fail-fast skips them
 * when an earlier step fails. `all` does not build the distributable. The
 * rehearsal runs when a path in `upgrade_history_inputs.mts` changed.
 *
 * The first failing step stops the run, and later steps are reported as skipped.
 * `all` runs its tasks concurrently and reports every failure in one pass.
 *
 * `--reporter=dot` keeps a passing run's output compact; on failure vitest
 * still emits the full per-test diff and stack, which we replay verbatim.
 *
 * The run starts with a clean working tree. The first pass commits files that
 * `all` rewrote before the test and build steps run. Later rewrites amend that
 * commit. If any changed file is outside the size snapshot, a second pass uses
 * {@link rerunRefs} to select checks for the fixup commit.
 */
function prePushSteps({ checks, tests, testsLabel, build }: PassRefs): Step[] {
  return [
    {
      name: 'all',
      description: 'Schema gen, lint, prettier, type-check, license allowlist',
      command: 'node',
      args: ['./apps/dev-cli/checks/all.mts', `--base=${checks}`],
      fixes: true,
    },
    {
      name: 'test:run',
      description: `Unit tests affected ${testsLabel}`,
      command: 'pnpm',
      args: ['test:run', `--changed=${tests}`, '--reporter=dot'],
    },
    {
      name: 'test:integration:clickhouse',
      description: 'Affected ClickHouse integration tests (chDB engine, in-process)',
      command: 'node',
      args: [
        './apps/dev-cli/checks/integration_test_run.mts',
        `--changed=${tests}`,
        '--project',
        '@noemata/clickhouse/*',
        '--reporter=dot',
      ],
      env: { NOEMATA_CH_ENGINE: 'chdb' },
    },
    {
      name: 'build',
      description:
        build === null
          ? 'Build the distributable; record its size snapshot'
          : 'Build the distributable if a build input changed; record its size snapshot',
      command: 'node',
      args: [
        './apps/dev-cli/checks/build_check.mts',
        ...(build === null ? [] : [`--changed=${build}`]),
      ],
    },
    {
      name: 'upgrade:history',
      description:
        'Rehearse upgrades from the last canary and each release if an upgrade input changed',
      command: 'node',
      args: ['./apps/dev-cli/checks/upgrade_history.mts', `--changed=${tests}`],
    },
  ];
}

/**
 * The first pass compares `HEAD` with `comparison.commit`: the merge base of the
 * configured base and `HEAD`, or a recent usable ledger entry (see
 * `pre_push_ledger.mts`). The build step may skip when that commit's snapshot
 * still describes the distributable: a ledger commit passed the build step, and
 * a complete merge base is on origin/main or holds the tree of a ledger commit.
 */
function firstPassRefs(comparison: Comparison): PassRefs {
  const ref = `${comparison.commit}..`;
  return {
    checks: ref,
    tests: ref,
    testsLabel: comparison.fromLedger
      ? `by the ${comparison.changedFiles} files that differ from ${short(comparison.commit)}, which passed this gate`
      : `since ${changedBase}`,
    build: comparison.fromLedger || comparison.complete ? ref : null,
  };
}

/**
 * The second pass checks the fixup commit `fixupHead`. `all` checks files
 * changed since `startingHead` to confirm its fixers converge. The test steps
 * select tests affected by files changed after `testedHead`, the commit the
 * first-pass test steps used. The build step compares with `fixupHead`, whose
 * snapshot the first-pass build produced.
 */
function rerunRefs({
  startingHead,
  testedHead,
  fixupHead,
}: {
  startingHead: string;
  testedHead: string;
  fixupHead: string;
}): PassRefs {
  return {
    checks: `${startingHead}..`,
    tests: `${testedHead}..`,
    testsLabel: `by the files rewritten after ${short(testedHead)}`,
    build: `${fixupHead}..`,
  };
}

/**
 * Returns true when Git started the gate. Git resolves pushed commits before
 * starting the gate, so their contents are fixed and a new fixup commit cannot
 * be part of the current push.
 */
const invokedByGit = isHookInvocation(process.env);

function formatDuration(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

/** Reports a blocked push and stops. */
function fail(reason: string, entries: StatusEntry[] = []): never {
  const listing = entries.length === 0 ? '' : `\n${formatStatusEntries(entries)}`;
  process.stderr.write(`\n${reason}${listing}\n`);
  process.exit(1);
}

/** Runs one step to completion, capturing combined output. Never rejects. */
function runStep(step: Step, lease: ChecksLockLease): Promise<Result> {
  const start = performance.now();
  return new Promise<Result>((resolve) => {
    const child = lease.spawn(step.command, step.args, {
      cwd: rootDir,
      env: { ...execOpts.env, ...step.env },
      stdio: 'pipe',
    });

    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => chunks.push(chunk));

    const finish = (exitCode: number | null) => {
      resolve({
        name: step.name,
        passed: exitCode === 0,
        durationMs: performance.now() - start,
        exitCode,
        output: Buffer.concat(chunks).toString('utf8').trimEnd(),
      });
    };

    child.on('error', (error) => {
      chunks.push(Buffer.from(`Failed to spawn '${step.command}': ${error.message}\n`));
      finish(1);
    });
    child.on('close', (code) => finish(code));
  });
}

function report(title: string, steps: Step[], results: Result[], totalMs: number): void {
  for (const result of results.filter((r) => !r.passed)) {
    process.stdout.write(`\n${'━'.repeat(72)}\n`);
    process.stdout.write(`FAIL: ${result.name} (exit ${result.exitCode})\n`);
    process.stdout.write(`${'━'.repeat(72)}\n`);
    process.stdout.write(`${result.output || '(no output)'}\n`);
  }

  const ran = new Set(results.map((r) => r.name));
  process.stdout.write(`\n${'═'.repeat(72)}\n`);
  process.stdout.write(`${title}  (total ${formatDuration(totalMs)})\n`);
  process.stdout.write(`${'═'.repeat(72)}\n`);
  for (const step of steps) {
    const result = results.find((r) => r.name === step.name);
    const label = result === undefined ? 'SKIP' : result.passed ? 'PASS' : 'FAIL';
    const duration =
      result === undefined ? '   -  ' : formatDuration(result.durationMs).padStart(7);
    process.stdout.write(`${label}  ${step.name.padEnd(28)} ${duration}\n`);
  }

  const failed = results.filter((r) => !r.passed).length;
  const skipped = steps.length - ran.size;
  process.stdout.write(
    `\n${results.length - failed} passed, ${failed} failed, ${skipped} skipped\n`,
  );
}

/**
 * Runs every step fail-fast, reports, and exits non-zero if any failed. With
 * `commitFixes`, the rewrites of a step that `fixes` are committed before the
 * next step. Returns `HEAD` after the last such commit: the commit the later
 * steps ran on.
 */
async function runPass(
  title: string,
  steps: Step[],
  lease: ChecksLockLease,
  { commitFixes }: { commitFixes: boolean },
): Promise<{ testedHead: string | undefined }> {
  const start = performance.now();
  const results: Result[] = [];
  let testedHead = headSha();
  for (const step of steps) {
    process.stdout.write(`▶  ${step.name} — ${step.description}\n`);
    const result = await runStep(step, lease);
    const mark = result.passed ? '✔' : '✘';
    process.stdout.write(
      `${mark}  ${step.name} ${result.passed ? 'passed' : 'failed'} in ${formatDuration(result.durationMs)}\n`,
    );
    results.push(result);
    if (!result.passed) {
      // Fail fast: skip the remaining steps rather than burn minutes on them.
      break;
    }
    if (commitFixes && step.fixes === true) {
      commitCheckFixups();
      testedHead = headSha();
    }
  }

  report(title, steps, results, performance.now() - start);
  if (results.some((r) => !r.passed)) {
    process.exit(1);
  }
  return { testedHead };
}

const startingHead = headSha();

/**
 * Commits files rewritten by the check steps. The first commit of a run is a
 * new fixup commit, and later rewrites amend it, so a run adds at most one
 * commit. The quality-gates stamp moves to the new commit.
 *
 * The gate needs a branch to advance. It stops when HEAD is detached.
 */
function commitCheckFixups(): void {
  const entries = statusEntries();
  if (entries.length === 0) {
    return;
  }

  process.stdout.write(`\nThe checks rewrote files:\n${formatStatusEntries(entries)}\n`);
  if (currentBranch() === undefined) {
    fail(
      "HEAD is detached, so the gate won't commit these — commit them on a branch, then push again.",
    );
  }

  const previous = headSha();
  const amend = previous !== startingHead;
  let sha: string;
  try {
    sha = commitFixups(entries, { amend });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fail(`Could not commit them (${message}) — commit them yourself, then push again.`);
  }
  process.stdout.write(`${amend ? 'Added to' : 'Committed as'} ${short(sha)}.\n`);
  // A mechanical fixup commit carries its parent's quality-gates stamp forward.
  // Without the carry-forward, the retry push is refused for the commit the
  // checks themselves just made.
  if (previous !== undefined) {
    carryStamp(previous, sha);
  }
}

/**
 * How long a git-started run waits for git to write the pushed refs and close
 * stdin when the hook script did not pass `--hook`.
 */
const PUSHED_REFS_TIMEOUT_MS = 2000;
const hookFlag = process.argv.includes('--hook');

/** The branches git is pushing, or `undefined` when git did not start the gate for a push. */
const pushed =
  hookFlag || invokedByGit
    ? await readPushedBranches({ hook: hookFlag, timeoutMs: PUSHED_REFS_TIMEOUT_MS })
    : undefined;
if (pushed?.length === 0) {
  process.stdout.write('✔  The push updates no branch — nothing to verify.\n');
  process.exit(0);
}

/** The branches the guards check: the pushed ones, or the checked-out one for a hand run. */
const guarded = pushed ?? [{ branch: currentBranch(), sha: startingHead }];

// Refuse pushes to a branch whose PR is already merged or closed, so the
// commits don't quietly land on a dead branch. Cheapest of the guards: one
// concurrent `gh` call per branch, and fails open when `gh` is unavailable or
// unauthenticated.
const prStateBlock = await checkPrStateGates(guarded.map(({ branch }) => branch));
if (prStateBlock !== undefined) {
  fail(`Blocked by the PR-state pre-push guard: ${prStateBlock}`);
}

// Fail fast on the skill-usage gate before spending minutes on checks and
// tests: only agent pushes are affected, and only when quality-gates wasn't run
// against a commit being pushed.
for (const { branch, sha } of guarded) {
  const qualityGateBlock = checkQualityGate(sha);
  if (qualityGateBlock !== undefined) {
    fail(
      `Blocked by the quality-gates pre-push guard${branch === undefined ? '' : ` for ${branch}`}: ` +
        `${qualityGateBlock}\n` +
        `AGENTS.md requires confirming each gate against the commit being pushed.`,
    );
  }
}

const startingEntries = statusEntries();
// Git has fixed the commits it pushes, so each one can rely on an earlier pass
// of its tree. A hand run always runs the checks, and the gate itself runs only
// on `HEAD`. A git-started run without pushed refs checks `HEAD` when the tree
// is clean.
const candidates =
  pushed ??
  (invokedByGit && startingHead !== undefined && startingEntries.length === 0
    ? [{ branch: currentBranch() ?? 'HEAD', sha: startingHead }]
    : []);
if (candidates.length > 0) {
  const passed = passedCommits(
    candidates.map(({ sha }) => sha),
    usableEntries(readLedger(), changedBase),
  );
  const verdict = pushVerdict({
    branches: candidates,
    head: startingHead,
    passedAs: (sha) => passed.get(sha),
  });
  for (const { branch, sha, passedAs } of verdict.passed) {
    process.stdout.write(
      `✔  pre-push already passed for the tree of ${short(sha)} (${branch})` +
        (passedAs === sha ? '' : ` as ${short(passedAs)}`) +
        ' — skipping.\n',
    );
  }
  if ('skip' in verdict.next) {
    process.exit(0);
  }
  if ('refuse' in verdict.next) {
    fail(
      'These pushed commits have not passed the gate, which runs only on HEAD:\n' +
        verdict.next.refuse.unverified
          .map(({ branch, sha }) => `  ${branch} ${short(sha)}`)
          .join('\n') +
        '\nCheck out each branch and run `pnpm pre-push`, then push again.',
    );
  }
}

// Starting clean is both a fail-fast (no point spending minutes of checks on
// changes that must be committed first) and the premise of the autofix commit:
// it makes every later change attributable to the checks rather than the author.
if (startingEntries.length > 0) {
  fail(
    'Working tree has uncommitted changes — commit or stash them before pushing:',
    startingEntries,
  );
}

// Taken after the cheap guards, so a run they refuse never queues behind
// another worktree's checks. Held through both passes.
const lease = await holdChecksLock('pnpm pre-push');

// Read after the lock, which also holds back the ledger writes of other worktrees.
const comparison = chooseRunComparison(
  usableEntries(readLedger(), changedBase),
  changedBase,
  DEFAULT_PRE_PUSH_BASE,
);
if (comparison === undefined) {
  fail(`Git cannot find the merge base of ${changedBase} and HEAD.`);
}
const { testedHead } = await runPass(
  'Pre-push summary',
  prePushSteps(firstPassRefs(comparison)),
  lease,
  { commitFixes: true },
);
commitCheckFixups();

const fixupHead = headSha();
const rewritten = startingHead === undefined ? [] : pathsChangedSince(startingHead);
if (
  startingHead !== undefined &&
  testedHead !== undefined &&
  fixupHead !== undefined &&
  fixupsNeedRerun(rewritten)
) {
  process.stdout.write('\nRe-running the pipeline over the fixup commit.\n\n');
  await runPass(
    'Pre-push summary (re-run over the fixup commit)',
    prePushSteps(rerunRefs({ startingHead, testedHead, fixupHead })),
    lease,
    { commitFixes: false },
  );

  // One shot only: dirt after an autofix commit means a fixer is rewriting its
  // own output, and looping on that would push commit after commit forever.
  const remaining = statusEntries();
  if (remaining.length > 0) {
    fail(
      'The checks rewrote files again after committing their fixups — a fixer is not converging. ' +
        'The gate commits one round and no more, so commit or revert these yourself:',
      remaining,
    );
  }
} else if (rewritten.length > 0) {
  process.stdout.write(
    'The fixup commit holds only the distribution snapshot. The pipeline does not run again.\n',
  );
}

// Record the pass, so the push that follows a hand run doesn't repeat it, and so
// a later run compares with this commit.
const verified = headSha();
const verifiedTree = verified && treeOf(verified);
if (verified !== undefined && verifiedTree !== undefined) {
  await recordInLedger({
    commit: verified,
    tree: verifiedTree,
    base: changedBase,
    complete: comparison.complete,
  });
}

if (verified !== undefined && verified !== startingHead && invokedByGit) {
  fail(
    `Committed the check fixups as ${short(verified)}, which git can't add to a push it has ` +
      `already resolved. Run \`git push\` again — the gate is verified for that commit, so it ` +
      `passes immediately.`,
  );
}
