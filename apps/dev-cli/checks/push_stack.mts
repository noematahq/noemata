import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { execOpts, rootDir } from './check_context.mts';
import { holdChecksLock } from './checks_lock.mts';
import { gitSucceeds, resolveCommit, short } from './git_state.mts';
import { passedCommits, readLedger, usableEntries } from './pre_push_ledger.mts';
import {
  currentBranch,
  formatStatusEntries,
  headSha,
  prePushBase,
  statusEntries,
} from './pre_push_tree.mts';
import { checkPrStateGates } from './pr_state_check.mts';
import {
  formatStackSummary,
  parsePushStackArgs,
  passedOutcome,
  pushChangesRefs,
  PUSH_STACK_USAGE,
  type BranchRow,
} from './push_stack_plan.mts';
import { carryStamp, checkQualityGate } from './quality_gates_check.mts';

/**
 * `pnpm push-stack <bottom> … <top>` gates the branches of a stack bottom-up
 * under one checks lock and pushes the branches that passed.
 *
 * Each branch must contain the preceding branch's tip and have a quality-gates
 * stamp (`pnpm gates:mark --stack <branches>`). The command skips branches
 * whose trees already passed. If a gate adds a fixup commit, the command
 * rebases later branches onto it and carries their stamps forward. The command
 * stops at the first failure, pushes branches that passed in one atomic
 * `git push --force-with-lease`, and restores the starting checkout.
 */
const args = parsePushStackArgs(process.argv.slice(2));
if (args === undefined) {
  process.stderr.write(PUSH_STACK_USAGE);
  process.exit(2);
}
const { branches, remote, push } = args;

function fail(reason: string): never {
  process.stderr.write(`\n✘  ${reason}\n`);
  process.exit(1);
}

/** Runs Git with output in the terminal and returns whether the command succeeded. */
function runGit(argv: string[]): boolean {
  return spawnSync('git', argv, { cwd: rootDir, stdio: 'inherit' }).status === 0;
}

const dirty = statusEntries();
if (dirty.length > 0) {
  fail(`The working tree has uncommitted changes:\n${formatStatusEntries(dirty)}`);
}

const startTips = branches.map((branch) => {
  const tip = resolveCommit(`refs/heads/${branch}`);
  if (tip === undefined) {
    fail(`${branch} is not a local branch.`);
  }
  return tip;
});

for (let index = 1; index < branches.length; index++) {
  if (!gitSucceeds(['merge-base', '--is-ancestor', startTips[index - 1]!, startTips[index]!])) {
    fail(
      `${branches[index]} does not contain the tip of ${branches[index - 1]}. ` +
        'Rebase it onto that branch first.',
    );
  }
}

// The guards the final push applies, checked before any gate runs.
const prStateBlock = await checkPrStateGates(branches);
if (prStateBlock !== undefined) {
  fail(`The PR-state guard refuses the push: ${prStateBlock}`);
}
const unstamped = branches.flatMap((branch, index) => {
  const block = checkQualityGate(startTips[index]);
  return block === undefined ? [] : [`  ${branch}: ${block}`];
});
if (unstamped.length > 0) {
  fail(
    `The quality-gates guard refuses these branches:\n${unstamped.join('\n')}\n` +
      `Confirm the gates for each branch, then run \`pnpm gates:mark --stack ${branches.join(' ')}\`.`,
  );
}

const startingBranch = currentBranch();
const startingSha = headSha();
const { env: lockEnv } = await holdChecksLock('pnpm push-stack');
const changedBase = prePushBase(process.env);

const rows: BranchRow[] = branches.map((branch, index) => ({
  branch,
  outcome: 'not_run',
  seconds: null,
  before: startTips[index]!,
  after: startTips[index]!,
}));

try {
  for (const [index, row] of rows.entries()) {
    if (!runGit(['switch', '--quiet', row.branch])) {
      row.outcome = 'failed';
      break;
    }
    const parent = rows[index - 1];
    if (parent !== undefined && parent.after !== parent.before) {
      process.stdout.write(
        `\n▶  ${row.branch}: rebasing onto ${parent.branch} ${short(parent.after)}\n`,
      );
      if (!runGit(['rebase', '--quiet', '--onto', parent.after, parent.before])) {
        runGit(['rebase', '--abort']);
        row.outcome = 'failed';
        break;
      }
      row.after = headSha() ?? row.after;
      // A rebase onto a fixup commit is mechanical, so the stamp carries over.
      carryStamp(row.before, row.after);
    }
    if (passedCommits([row.after], usableEntries(readLedger(), changedBase)).size > 0) {
      row.outcome = 'passed_before';
      process.stdout.write(`\n✔  ${row.branch}: its tree already passed the gate.\n`);
      continue;
    }
    process.stdout.write(`\n▶  ${row.branch}: pnpm pre-push\n`);
    const start = performance.now();
    const gate = spawnSync('pnpm', ['pre-push'], {
      ...execOpts,
      env: { ...execOpts.env, ...lockEnv },
    });
    row.seconds = (performance.now() - start) / 1000;
    if (gate.status !== 0) {
      row.outcome = 'failed';
      break;
    }
    row.outcome = 'gated';
    row.after = headSha() ?? row.after;
  }
} finally {
  if (startingBranch !== undefined) {
    if (currentBranch() !== startingBranch) {
      runGit(['switch', '--quiet', startingBranch]);
    }
  } else if (startingSha !== undefined) {
    runGit(['switch', '--quiet', '--detach', startingSha]);
  }
}

const passed = rows.filter(({ outcome }) => passedOutcome(outcome));
let pushed = false;
if (push && passed.length > 0) {
  const pushArgs = [
    '--force-with-lease',
    '--atomic',
    remote,
    ...passed.map(({ branch }) => branch),
  ];
  // Git runs the hook even when every ref is up to date, and the hook then
  // receives no refs to check.
  const preview = spawnSync(
    'git',
    ['push', '--dry-run', '--porcelain', '--no-verify', ...pushArgs],
    {
      cwd: rootDir,
      encoding: 'utf8',
    },
  );
  if (preview.status === 0 && !pushChangesRefs(preview.stdout)) {
    process.stdout.write(`\n✔  ${remote} already has every branch that passed.\n`);
    pushed = true;
  } else {
    process.stdout.write(`\n▶  git push --force-with-lease --atomic ${remote}\n`);
    pushed =
      spawnSync('git', ['push', '--set-upstream', ...pushArgs], {
        ...execOpts,
        env: { ...process.env, ...lockEnv },
      }).status === 0;
  }
}

process.stdout.write(`\nStack summary (bottom first):\n${formatStackSummary(rows, pushed)}\n`);
if (passed.length < rows.length || (push && !pushed)) {
  process.exit(1);
}
