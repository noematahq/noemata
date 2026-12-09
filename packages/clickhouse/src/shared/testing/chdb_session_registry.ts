import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';

const require = createRequire(import.meta.url);
const chdb: { Session: ChDBSessionCtor } = require('chdb');

/**
 * Minimal view of chDB's async query result — only `bytes()` is used, to
 * pull binary (ArrowStream) output back in memory without the sync
 * `query()` path's NUL-truncation.
 */
interface ChDBQueryResult {
  bytes(): Uint8Array;
}

interface ChDBAsyncQueryOptions {
  format?: string;
  signal?: AbortSignal;
  timeout?: number;
}

interface ChDBNativeSession {
  path: string;
  query(sql: string, format?: string): string;
  queryAsync(sql: string, opts?: ChDBAsyncQueryOptions): Promise<ChDBQueryResult>;
  cleanup(): void;
}

interface ChDBSessionCtor {
  new (path?: string): ChDBNativeSession;
}

/**
 * Handle to a per-`sessionId` chDB `Session` for the current worker
 * process. Sessions are cached lazily: the first
 * {@link acquireChDBSession} call for an id creates the session, every
 * subsequent call returns the same handle. Cleanup happens once on
 * worker exit — chDB sessions are process-local and there is no
 * meaningful cross-process refcount, so attempting to track handle
 * lifetimes from individual callers led to leaks when one factory
 * acquired the session and another consumer (e.g. an external-tables
 * executor) held an implicit reference with no release path.
 */
export interface ChDBSessionHandle {
  sessionId: string;
  session: ChDBNativeSession;
  tmpDir: string;
}

interface SessionEntry {
  sessionId: string;
  session: ChDBNativeSession;
  tmpDir: string;
}

/**
 * The `max_threads` of every session in this worker, from
 * `NOEMATA_CHDB_MAX_THREADS`, which integration runs set
 * (vitest.integration_parallelism.ts, integration_test_run.mts). Unset, chDB
 * uses one thread per core.
 */
const MAX_THREADS = parseMaxThreads(process.env.NOEMATA_CHDB_MAX_THREADS);

function parseMaxThreads(value: string | undefined): number | undefined {
  if (value === undefined || value === '') {
    return undefined;
  }
  const threads = Number(value);
  if (!Number.isInteger(threads) || threads < 1) {
    throw new Error(`NOEMATA_CHDB_MAX_THREADS must be a positive integer, got '${value}'`);
  }
  return threads;
}

const sessions = new Map<string, SessionEntry>();
let exitHookRegistered = false;

/**
 * Get (or lazily create) the chDB session for the given `sessionId` in
 * this worker process. Idempotent: every call with the same id returns
 * the same underlying session.
 */
export function acquireChDBSession(sessionId: string): ChDBSessionHandle {
  registerExitHook();
  const existing = sessions.get(sessionId);
  if (existing) {
    return existing;
  }

  const tmpDir = mkdtempSync(joinPath(tmpdir(), `noemata-chdb-${sanitize(sessionId)}-`));
  const sessionDir = joinPath(tmpDir, 'session');
  let session: ChDBNativeSession;
  try {
    session = new chdb.Session(sessionDir);
  } catch (error) {
    // Session ctor allocates native state; if it throws, the
    // mkdtempSync directory would leak forever without this cleanup.
    rmSync(tmpDir, { recursive: true, force: true });
    throw error;
  }
  const entry: SessionEntry = { sessionId, session, tmpDir };
  sessions.set(sessionId, entry);
  if (MAX_THREADS !== undefined) {
    // The session keeps the setting for every later query.
    session.query(`SET max_threads = ${MAX_THREADS}`);
  }
  return entry;
}

/**
 * Tear down every cached session in this process. Called automatically
 * on worker exit; exposed for explicit cleanup in tests that need to
 * drop session state mid-run.
 */
function teardownAllChDBSessions(): void {
  for (const entry of [...sessions.values()]) {
    sessions.delete(entry.sessionId);
    try {
      entry.session.cleanup();
    } catch {
      /* best-effort */
    }
    try {
      rmSync(entry.tmpDir, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
}

function registerExitHook(): void {
  if (exitHookRegistered) {
    return;
  }
  exitHookRegistered = true;
  // `exit` fires when the process ends on its own, and cleanup() is sync per
  // chdb-node's binding. Vitest stops a fork worker with SIGTERM, which skips
  // `exit`; under Vitest the session directories sit in the run's temporary
  // directory, which vitest.temp_directory.ts removes.
  process.on('exit', teardownAllChDBSessions);
}

function sanitize(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 32);
}
