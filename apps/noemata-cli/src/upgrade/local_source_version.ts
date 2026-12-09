import type { File } from '@noemata/cwd/file_system';
import type { DeploymentHistory } from '@noemata/cwd/deployment/history';
import type { DeploymentRevision } from '@noemata/cwd/deployment/revision';
import { upgradeRowTriggers, ROW_TRIGGERS_MIGRATION } from './migrations/0004_row_triggers.ts';
import { UpgradeError } from './upgrade_errors.ts';

/** Finds the input schema for a checkout that has not yet applied the shared row-trigger migration. */
export async function localSourceVersion(
  history: DeploymentHistory,
  revision: DeploymentRevision,
  completed: readonly string[],
  signal: AbortSignal,
): Promise<number> {
  if (completed.includes(ROW_TRIGGERS_MIGRATION)) {
    return revision.schema_version;
  }
  let source = revision;
  while (source.parent !== null && source.migrations?.includes(ROW_TRIGGERS_MIGRATION)) {
    source = await history.revision(source.parent, signal);
  }
  return source.schema_version;
}

/** Rejects row interactions whose source version cannot be recovered after another checkout upgrades. */
export function ambiguousSourceVersion(file: File, previous: number, current: number): number {
  try {
    if (upgradeRowTriggers(file, previous).hash === file.hash) {
      return current;
    }
  } catch (error) {
    if (!UpgradeError.is(error)) {
      throw error;
    }
  }
  throw new UpgradeError(
    `${file.path}: the deployment was upgraded elsewhere, and these row interactions have no recorded source version. Move the file aside, finish the upgrade, then restore it in the current format. See https://noemata.sh/docs/workspace/upgrading/#links-without-a-source-version`,
  );
}
