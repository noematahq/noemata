import picomatch from 'picomatch';

/**
 * The files whose change makes the pre-push gate rehearse upgrades: the
 * upgrade command and its migrations, the schema version bounds and
 * snapshots, and the rehearsal's own scripts.
 */
export const UPGRADE_HISTORY_INPUTS = [
  'apps/noemata-cli/src/upgrade/**',
  'packages/cwd/src/shared/deployment/deployment_schema_version.json',
  'packages/deployment/src/schema_versions/**',
  'apps/dev-cli/checks/upgrade_history*.mts',
];

/** Whether the rehearsal runs, and the reason it prints. */
export type UpgradeHistoryDecision = { run: string } | { skip: string };

const isInput = picomatch(UPGRADE_HISTORY_INPUTS, { dot: true });

/**
 * Decides whether `changed`, as paths relative to the repository root, require
 * the rehearsal. `undefined` stands for a diff that Git could not list.
 */
export function upgradeHistoryDecision(
  changed: readonly string[] | undefined,
): UpgradeHistoryDecision {
  if (changed === undefined) {
    return { run: 'git could not list the changed files' };
  }
  const input = changed.find((file) => isInput(file));
  if (input !== undefined) {
    return { run: `${input} is an upgrade input` };
  }
  const files = changed.length === 1 ? 'file' : 'files';
  return { skip: `no upgrade input among the ${changed.length} changed ${files}` };
}
