import type { ClickHouseClient } from '@clickhouse/client';
import type { CacheClearScope } from '../config/gantry_config.ts';
import { clickHouseCommand } from './ch_http.ts';

/**
 * Statements that drop the ClickHouse caches a cold run must start without.
 * `COMPILED EXPRESSION CACHE` errors with `SUPPORT_IS_DISABLED` on non-JIT
 * builds; that's "already cold", treated as OK.
 *
 * `query` scope drops only the query-result cache — safe on a shared CH (the
 * mark/uncompressed drops below would evict every tenant's hot data).
 */
const STATEMENTS_BY_SCOPE: Record<CacheClearScope, readonly string[]> = {
  query: ['SYSTEM DROP QUERY CACHE'],
  all: [
    'SYSTEM DROP QUERY CACHE',
    'SYSTEM DROP MARK CACHE',
    'SYSTEM DROP UNCOMPRESSED CACHE',
    'SYSTEM DROP COMPILED EXPRESSION CACHE',
  ],
};

interface CacheClearStatement {
  sql: string;
  ok: boolean;
  /** Present only when {@link ok} is false, for the caller to report. */
  error?: string;
}

export interface CacheClearResult {
  ok: boolean;
  statements: CacheClearStatement[];
}

const NON_JIT = /SUPPORT_IS_DISABLED|without the support for JIT/;

async function dropOne(ch: ClickHouseClient, sql: string): Promise<CacheClearStatement> {
  try {
    await clickHouseCommand(ch, sql);
    return { sql, ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (NON_JIT.test(message)) {
      // No JIT build means there is no compiled-expression cache — already cold.
      return { sql, ok: true };
    }
    return { sql, ok: false, error: message };
  }
}

/**
 * Drop the ClickHouse caches before a run. On a shared/external server even the
 * `all` scope only touches caches (never the data path), but the mark/uncompressed
 * drops still evict every tenant's hot data — use `query` scope there.
 */
async function clearClickHouseCaches(
  ch: ClickHouseClient,
  scope: CacheClearScope,
): Promise<CacheClearResult> {
  const statements = await Promise.all(STATEMENTS_BY_SCOPE[scope].map((sql) => dropOne(ch, sql)));
  return { ok: statements.every((statement) => statement.ok), statements };
}

/** Clear caches with a few retries — a momentary refusal must not abort a run. */
export async function clearWithRetry(
  ch: ClickHouseClient,
  scope: CacheClearScope,
  attempts = 3,
): Promise<CacheClearResult> {
  let last: CacheClearResult = { ok: false, statements: [] };
  for (let attempt = 0; attempt < attempts; attempt++) {
    last = await clearClickHouseCaches(ch, scope);
    if (last.ok) {
      return last;
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  return last;
}
