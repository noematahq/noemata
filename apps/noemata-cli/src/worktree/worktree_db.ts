import { text } from 'node:stream/consumers';
import { toSafeIdentifier } from '@noemata/clickhouse/shared/to_safe_identifier.ts';
import type { DBWork } from '@noemata/std/db_work.ts';
import type { DBConnection } from '@noemata/client/types.ts';

/** Worktree cleanup is operator-initiated, one statement at a time. */
const ADMIN: DBWork = { kind: 'admin' };

/** Minimal logger surface shared by the worktree commands. */
export interface WorktreeLogger {
  info(message: string): void;
  warn(message: string): void;
}

/**
 * Drop a worktree's deployment database, honoring dry-run. A `null` connection
 * (no database configured) is a no-op so process-only flows still work.
 */
export async function dropWorktreeDatabase(
  connection: DBConnection | null,
  name: string,
  context: { dryRun: boolean; logger: WorktreeLogger },
): Promise<void> {
  if (connection === null) {
    return;
  }
  if (context.dryRun) {
    context.logger.info(`[dry-run] would drop database ${name}`);
    return;
  }
  await connection.dropDatabase(name, null);
  context.logger.info(`Dropped database ${name}`);
}

/**
 * Resource-attribute key the collector tags `file_log` telemetry with so a
 * worktree's rows can be purged by instance. Must match the literal key in the
 * dev-remote collector override YAML.
 */
export const COLLECTOR_INSTANCE_ATTRIBUTE = 'noemata.collector.instance';

// TODO(multi-backend): the OTel table/column names and the ClickHouse-specific
// query syntax in buildCollectorInstancePurge (map subscript `[...]`,
// `{name:Type}` bind params, `FORMAT JSONEachRow`, lightweight `DELETE`) are
// hardcoded for ClickHouse. Generalize per database backend — and to other
// tagged signals/tables — when needed. Today the tag lands only in `otel_logs`
// (`file_log` → logs).
const TELEMETRY_TABLE = 'otel_logs';
const RESOURCE_ATTRIBUTES_COLUMN = 'ResourceAttributes';

interface CollectorInstancePurge {
  countSQL: string;
  deleteSQL: string;
  params: Record<string, string>;
}

/** `<database>.<table>` with both segments validated as identifiers. */
function qualify(database: string, table: string): string {
  return `${toSafeIdentifier(database, 'database')}.${toSafeIdentifier(table, 'table')}`;
}

/**
 * Count + lightweight-delete statements for every row in `database` tagged with
 * `instance`. The attribute key and instance value are bound as parameters; the
 * database is the only interpolated identifier, validated by `toSafeIdentifier`.
 */
export function buildCollectorInstancePurge(
  database: string,
  instance: string,
): CollectorInstancePurge {
  const table = qualify(database, TELEMETRY_TABLE);
  const where = `${RESOURCE_ATTRIBUTES_COLUMN}[{key:String}] = {instance:String}`;
  return {
    countSQL: `SELECT count() AS rows FROM ${table} WHERE ${where} FORMAT JSONEachRow`,
    deleteSQL: `DELETE FROM ${table} WHERE ${where}`,
    params: { key: COLLECTOR_INSTANCE_ATTRIBUTE, instance },
  };
}

/**
 * Deletes the collector telemetry a worktree tagged in the shared telemetry
 * `database`. Everything else a worktree owns is in its own database, which
 * {@link dropWorktreeDatabase} drops. A failure is reported and does not stop
 * the cleanup.
 */
export async function purgeWorktreeData(
  connection: DBConnection | null,
  instance: string,
  context: { database: string; dryRun: boolean; logger: WorktreeLogger },
): Promise<void> {
  if (connection === null) {
    return;
  }
  try {
    const { countSQL, deleteSQL, params } = buildCollectorInstancePurge(context.database, instance);
    const counted = await connection.exec({ query: countSQL, query_params: params }, ADMIN, null);
    const rows = parseCount(await text(counted.stream));
    if (rows === 0) {
      return;
    }
    if (!context.dryRun) {
      const deleted = await connection.exec(
        { query: deleteSQL, query_params: params },
        ADMIN,
        null,
      );
      await text(deleted.stream); // drain
    }
    context.logger.info(
      context.dryRun
        ? `[dry-run] would delete ${rows} collector telemetry row(s) for ${instance}`
        : `Purged ${rows} collector telemetry row(s) for ${instance}`,
    );
  } catch (error) {
    context.logger.warn(
      `Failed to purge collector telemetry for ${instance}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

/** Parse the `count()` from a single `JSONEachRow` line (`{"rows":"N"}`). */
function parseCount(body: string): number {
  const line = body.trim().split('\n')[0];
  if (!line) {
    return 0;
  }
  return Number((JSON.parse(line) as { rows?: string | number }).rows ?? 0);
}
