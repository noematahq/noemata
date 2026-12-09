import { worktreeDatabaseName } from '@noemata/workspace/worktree.ts';

/**
 * Env var the collector reads (via the dev-remote override) to tag
 * `file_log`-sourced telemetry with its originating instance. Set by
 * {@link getCollectorInstanceId} when `noemata compose up` launches the collector.
 */
export const COLLECTOR_INSTANCE_ENV = 'NOEMATA_COLLECTOR_INSTANCE';

/**
 * Returns the collector identifier for `worktreeName`: its file-store database
 * name (`noemata_wt_<name>`), or `main` for the primary checkout. An explicit
 * {@link COLLECTOR_INSTANCE_ENV} value overrides the derived identifier.
 */
export function getCollectorInstanceId(worktreeName: string | null): string {
  const override = process.env[COLLECTOR_INSTANCE_ENV];
  if (override !== undefined && override.length > 0) {
    return override;
  }
  return worktreeDatabaseName(worktreeName) ?? 'main';
}
