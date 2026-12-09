import * as clack from '@clack/prompts';
import type { ClickHouseFetch } from '@noemata/clickhouse/shared/db/create_clickhouse_db_runtime.ts';
import { toSafeIdentifier } from '@noemata/clickhouse/shared/to_safe_identifier.ts';
import { getWorktreePortOffset, resolveServicePort } from '@noemata/workspace/worktree.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { DEFAULT_CLICKHOUSE_HTTP_PORT } from '@noemata/project-config/db/db_clickhouse_config.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { deriveCollectorDatabase } from '../../project/db/derive_clickhouse_db.ts';
import { withProjectDB } from '../../project/db/project_db.ts';
import { ProjectDBUnavailableError } from '../../project/db/project_db_errors.ts';
import { FileStoreAuthError } from '../../project/db/project_file_store_errors.ts';
import { isMissingEnvError } from '../service_start.ts';
import { waitForReadyProbe } from '../process/readiness.ts';

/**
 * Best-effort ceiling for waiting on the collector's first telemetry export
 * before opening the browser. The server's own startup logs seed `otel_logs`
 * within a few seconds; past this we open anyway (e.g. when no telemetry is
 * flowing at all). Only logs are gated — `otel_metrics_*` (periodic export) and
 * `otel_traces` (needs an inbound request) legitimately lag longer, so their
 * frames may briefly render a not-yet-created error on first open. The wait
 * applies when the collector owns its tables (`collect.schema`). When the
 * deployment owns them, a publication creates the tables before the server
 * starts, and the first probe succeeds.
 */
const TELEMETRY_TABLE_TIMEOUT_MS = 15_000;

/** The one table guaranteed to be seeded at idle by the server's startup logs. */
const OTEL_LOGS_TABLE = 'otel_logs';

/**
 * One-shot probe: does `<database>.otel_logs` exist in the local ClickHouse?
 * `send` is the connection's `fetch`, which adds the account. `EXISTS TABLE`
 * returns `1`/`0` (never errors on a missing table or database), so a non-`1`
 * body — or any transport failure — reads as "not yet".
 */
export function otelLogsTableProbe(
  send: ClickHouseFetch,
  httpPort: number,
  database: string,
  timeoutMs = 1_000,
): () => Promise<boolean> {
  const table = `${toSafeIdentifier(database, 'database')}.${OTEL_LOGS_TABLE}`;
  const url = `http://127.0.0.1:${httpPort}/?query=${encodeURIComponent(`EXISTS TABLE ${table}`)}`;
  return async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await send(url, { signal: ctrl.signal });
      return res.ok && (await res.text()).trim() === '1';
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * Before opening the browser, wait (best-effort) for the collector to have
 * created the `otel_logs` table, so the first dashboards render data instead of
 * a wall of "table doesn't exist" errors while telemetry is still in flight.
 *
 * Only the local binary ClickHouse is gated — an external ClickHouse is the
 * operator's to manage — and any failure or timeout falls through so `noemata
 * up` never hangs on this. That includes accounts that ClickHouse does not
 * accept: the commands that need them report it.
 */
export async function waitForTelemetryTable(
  project: Project,
  logger: Logger,
  signal?: AbortSignal,
): Promise<void> {
  const { db } = project.config;
  if (!db) {
    return;
  }
  const variant = fromExternalVariant(db.clickhouse);
  if (variant.type !== 'binary') {
    return;
  }
  const httpPort = resolveServicePort(
    variant.value.http_port,
    DEFAULT_CLICKHOUSE_HTTP_PORT,
    getWorktreePortOffset(project.worktreeName),
  );
  const database = deriveCollectorDatabase(project.config, db);
  const ready = await withProjectDB({ project, logger }, async (projectDB) => {
    const { connection } = await projectDB.connect({
      requestTimeout: null,
      coordination: async () => 'none',
    });
    return waitForReadyProbe(
      otelLogsTableProbe(connection.fetch, httpPort, database),
      TELEMETRY_TABLE_TIMEOUT_MS,
      signal,
    );
  }).catch((error: unknown) => {
    if (
      isMissingEnvError(error) ||
      FileStoreAuthError.is(error) ||
      ProjectDBUnavailableError.is(error)
    ) {
      return false;
    }
    throw error;
  });
  if (!ready) {
    clack.log.warn(
      'Telemetry tables not ready yet; opening anyway. Dashboards may briefly show errors until data arrives.',
    );
  }
}
