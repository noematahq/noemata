import type { LeaseOptions, LeaseOutcome } from '../../shared/coordination/coordinator.ts';
import {
  LOCAL_ENTRY_RETENTION_MS,
  sweepLocalEntries,
  withLocalCoordinationEntries,
} from './local_coordination_entries.ts';

interface LeaseRow {
  holder: string | null;
  seq: number;
  expires_at: number;
}

/** Disk leases shared by the CLI and server processes of a local deployment. */
export class LocalLeases {
  private readonly directory: string;

  constructor(directory: string) {
    this.directory = directory;
  }

  async leaseMany(
    keys: readonly string[],
    holder: string,
    options: LeaseOptions,
  ): Promise<Map<string, LeaseOutcome>> {
    if (keys.length === 0) {
      return new Map();
    }
    return withLocalCoordinationEntries(this.directory, options.signal, (database) => {
      const now = Date.now();
      sweepLocalEntries(database, now - LOCAL_ENTRY_RETENTION_MS);
      const read = database.prepare('SELECT holder, seq, expires_at FROM leases WHERE key = ?');
      const write =
        database.prepare(`INSERT INTO leases (key, holder, seq, expires_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET holder = excluded.holder, seq = excluded.seq, expires_at = excluded.expires_at`);
      const outcomes = new Map<string, LeaseOutcome>();
      for (const key of new Set(keys)) {
        const existing = read.get(key) as LeaseRow | undefined;
        const floor = options.minimumSeq?.get(key) ?? 1;
        if (
          existing &&
          existing.holder !== null &&
          existing.holder !== holder &&
          existing.expires_at > now
        ) {
          outcomes.set(key, { lost: { holder: existing.holder } });
          continue;
        }
        const renewal = existing && existing.holder === holder && existing.expires_at > now;
        const seq = Math.max(renewal ? existing.seq : (existing?.seq ?? 0) + 1, floor);
        write.run(key, holder, seq, now + options.ttlMs);
        outcomes.set(key, { held: { seq } });
      }
      return outcomes;
    });
  }

  async releaseMany(
    keys: readonly string[],
    holder: string,
    signal: AbortSignal | null,
  ): Promise<void> {
    if (keys.length === 0) {
      return;
    }
    await withLocalCoordinationEntries(this.directory, signal, (database) => {
      const release = database.prepare(
        'UPDATE leases SET holder = NULL, expires_at = ? WHERE key = ? AND holder = ?',
      );
      const now = Date.now();
      for (const key of new Set(keys)) {
        release.run(now, key, holder);
      }
    });
  }
}
