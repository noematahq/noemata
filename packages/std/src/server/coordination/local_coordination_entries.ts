import type { DatabaseSync } from 'node:sqlite';
import { withLocalCoordinationDB } from './local_coordination_db.ts';

/** Keep expired fencing sequences for one day; callers use tenure-scoped keys. */
export const LOCAL_ENTRY_RETENTION_MS = 24 * 60 * 60 * 1000;

/** Initializes the expiring coordination tables and runs one transaction. */
export async function withLocalCoordinationEntries<T>(
  directory: string,
  signal: AbortSignal | null,
  operation: (database: DatabaseSync) => T,
): Promise<T> {
  return withLocalCoordinationDB(directory, signal, (database) => {
    database.exec(`
      CREATE TABLE IF NOT EXISTS claims (
        key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at REAL NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS claims_expiry ON claims (expires_at);
      CREATE TABLE IF NOT EXISTS leases (
        key TEXT PRIMARY KEY, holder TEXT, seq INTEGER NOT NULL, expires_at REAL NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS leases_expiry ON leases (expires_at);
    `);
    return operation(database);
  });
}

/** Removes expired claims and leases without deleting durable coordinator values. */
export function sweepLocalEntries(database: DatabaseSync, cutoff: number): number {
  const claims = database.prepare('DELETE FROM claims WHERE expires_at <= ?').run(cutoff);
  const leases = database.prepare('DELETE FROM leases WHERE expires_at <= ?').run(cutoff);
  return Number(claims.changes) + Number(leases.changes);
}
