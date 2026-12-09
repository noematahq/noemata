import type { ClaimOptions, ClaimOutcome } from '../../shared/coordination/coordinator.ts';
import {
  LOCAL_ENTRY_RETENTION_MS,
  sweepLocalEntries,
  withLocalCoordinationEntries,
} from './local_coordination_entries.ts';

/** Expiring claims shared by processes using the same local coordination directory. */
export class LocalClaims {
  private readonly directory: string;

  constructor(directory: string) {
    this.directory = directory;
  }

  async claimMany(
    claims: ReadonlyArray<{ key: string; value: string }>,
    options: ClaimOptions,
  ): Promise<Map<string, ClaimOutcome>> {
    if (claims.length === 0) {
      return new Map();
    }
    return withLocalCoordinationEntries(this.directory, options.signal, (database) => {
      const now = Date.now();
      sweepLocalEntries(database, now - LOCAL_ENTRY_RETENTION_MS);
      const read = database.prepare('SELECT value FROM claims WHERE key = ? AND expires_at > ?');
      const write = database.prepare(`INSERT INTO claims (key, value, expires_at) VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`);
      const outcomes = new Map<string, ClaimOutcome>();
      for (const { key, value } of claims) {
        // A repeated key uses the first request's value and outcome.
        if (outcomes.has(key)) {
          continue;
        }
        const existing = read.get(key, now);
        if (existing) {
          outcomes.set(key, { lost: { current: existing.value as string } });
        } else {
          write.run(key, value, now + options.ttlMs);
          outcomes.set(key, { won: {} });
        }
      }
      return outcomes;
    });
  }

  async unclaimMany(
    claims: ReadonlyArray<{ key: string; value: string }>,
    signal: AbortSignal | null,
  ): Promise<void> {
    if (claims.length === 0) {
      return;
    }
    await withLocalCoordinationEntries(this.directory, signal, (database) => {
      const remove = database.prepare('DELETE FROM claims WHERE key = ? AND value = ?');
      for (const { key, value } of claims) {
        remove.run(key, value);
      }
    });
  }

  async read(keys: readonly string[], signal: AbortSignal | null): Promise<Map<string, string>> {
    if (keys.length === 0) {
      return new Map();
    }
    return withLocalCoordinationEntries(this.directory, signal, (database) => {
      const now = Date.now();
      const read = database.prepare('SELECT value FROM claims WHERE key = ? AND expires_at > ?');
      const result = new Map<string, string>();
      for (const key of keys) {
        const row = read.get(key, now);
        if (row) {
          result.set(key, row.value as string);
        }
      }
      return result;
    });
  }
}
