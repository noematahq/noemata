import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedFiles } from './affected_test_files.mts';
import { withChecksLock } from './checks_lock.mts';
import { rootDir } from './git_state.mts';
import { upgradeHistoryDecision } from './upgrade_history_inputs.mts';

/**
 * Rehearses `noemata upgrade` from the builds that `history_rehearsal.ts`
 * lists, under the checks lock.
 *
 * `--changed=<ref>` skips the rehearsal when no upgrade input differs from
 * `<ref>` (see {@link upgradeHistoryDecision}). The pre-push gate passes it.
 * The remaining arguments go to the rehearsal: an optional ClickHouse binary.
 */
const rehearsal = fileURLToPath(
  new URL('../../noemata-cli/src/upgrade/testing/history_rehearsal.ts', import.meta.url),
);
const forwarded = process.argv.slice(2);
const changedArg = forwarded.find((arg) => arg.startsWith('--changed='));
if (changedArg !== undefined) {
  const decision = upgradeHistoryDecision(
    changedFiles(changedArg.slice('--changed='.length))?.map((file) =>
      path.relative(rootDir, file).split(path.sep).join('/'),
    ),
  );
  if ('skip' in decision) {
    process.stdout.write(`No upgrade rehearsal runs: ${decision.skip}.\n`);
    process.exit(0);
  }
  process.stdout.write(`Rehearsing upgrades: ${decision.run}.\n`);
}
const exitCode = await withChecksLock(
  'upgrade history rehearsal',
  (lease) =>
    new Promise<number>((resolve, reject) => {
      const child = lease.spawn(
        process.execPath,
        [rehearsal, ...forwarded.filter((arg) => arg !== changedArg)],
        { stdio: 'inherit' },
      );
      child.once('error', reject);
      child.once('close', (code) => resolve(code ?? 1));
    }),
);
process.exitCode = exitCode;
