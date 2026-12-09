import type {
  ClaimOptions,
  ClaimOutcome,
  Coordinator,
  CoordinatorValueWrite,
  LeaseOptions,
  LeaseOutcome,
} from '../../shared/coordination/coordinator.ts';
import {
  assertValidLeaseFloors,
  assertValidRetention,
  assertValidTtl,
  throwIfAborted,
} from '../../shared/coordination/coordinator.ts';
import { LocalValues } from './local_values.ts';
import { LocalLeases } from './local_leases.ts';
import { LocalClaims } from './local_claims.ts';
import { sweepLocalEntries, withLocalCoordinationEntries } from './local_coordination_entries.ts';

export interface LocalCoordinatorOptions {
  /** Directory containing the local coordination database. */
  directory: string;
}

/**
 * SQLite-backed coordination for processes sharing a directory on one machine.
 * Claims, leases and values survive restarts. Transactions serialize admission
 * and hash-conditional updates; connections close after each operation.
 * Expiring entries are swept after a retention horizon that preserves fencing
 * sequences. Durable values are excluded from sweeping.
 */
export class LocalCoordinator implements Coordinator {
  private readonly claims: LocalClaims;
  private readonly leases: LocalLeases;
  private readonly values: LocalValues;
  private readonly directory: string;

  constructor(options: LocalCoordinatorOptions) {
    this.directory = options.directory;
    this.claims = new LocalClaims(options.directory);
    this.values = new LocalValues(options.directory);
    this.leases = new LocalLeases(options.directory);
  }

  async readValues(
    keys: readonly string[],
    signal: AbortSignal | null,
  ): Promise<Map<string, string>> {
    throwIfAborted(signal);
    return this.values.read(keys, signal);
  }

  async listValues(prefix: string, signal: AbortSignal | null): Promise<Map<string, string>> {
    throwIfAborted(signal);
    return this.values.list(prefix, signal);
  }

  async compareAndSwap(
    writes: readonly CoordinatorValueWrite[],
    signal: AbortSignal | null,
  ): Promise<Set<string>> {
    throwIfAborted(signal);
    if (new Set(writes.map(({ key }) => key)).size !== writes.length) {
      throw new RangeError('A compare-and-swap batch must contain distinct keys');
    }
    return this.values.compareAndSwap(writes, signal);
  }

  async claim(key: string, value: string, options: ClaimOptions): Promise<ClaimOutcome> {
    const outcomes = await this.claimMany([{ key, value }], options);
    return outcomes.get(key)!;
  }

  async claimMany(
    claims: ReadonlyArray<{ key: string; value: string }>,
    options: ClaimOptions,
  ): Promise<Map<string, ClaimOutcome>> {
    throwIfAborted(options.signal);
    assertValidTtl(options.ttlMs);
    return this.claims.claimMany(claims, options);
  }

  async unclaim(key: string, value: string, signal: AbortSignal | null): Promise<void> {
    await this.unclaimMany([{ key, value }], signal);
  }

  async unclaimMany(
    claims: ReadonlyArray<{ key: string; value: string }>,
    signal: AbortSignal | null,
  ): Promise<void> {
    throwIfAborted(signal);
    await this.claims.unclaimMany(claims, signal);
  }

  async lease(key: string, holder: string, options: LeaseOptions): Promise<LeaseOutcome> {
    const outcomes = await this.leaseMany([key], holder, options);
    return outcomes.get(key)!;
  }

  async leaseMany(
    keys: readonly string[],
    holder: string,
    options: LeaseOptions,
  ): Promise<Map<string, LeaseOutcome>> {
    throwIfAborted(options.signal);
    assertValidTtl(options.ttlMs);
    assertValidLeaseFloors(options.minimumSeq);
    return this.leases.leaseMany(keys, holder, options);
  }

  async release(key: string, holder: string, signal: AbortSignal | null): Promise<void> {
    await this.releaseMany([key], holder, signal);
  }

  async releaseMany(
    keys: readonly string[],
    holder: string,
    signal: AbortSignal | null,
  ): Promise<void> {
    throwIfAborted(signal);
    await this.leases.releaseMany(keys, holder, signal);
  }

  async read(keys: readonly string[], signal: AbortSignal | null): Promise<Map<string, string>> {
    throwIfAborted(signal);
    return this.claims.read(keys, signal);
  }

  async sweep(retainMs: number, signal: AbortSignal | null): Promise<number> {
    throwIfAborted(signal);
    assertValidRetention(retainMs);
    return withLocalCoordinationEntries(this.directory, signal, (database) =>
      sweepLocalEntries(database, Date.now() - retainMs),
    );
  }
}
