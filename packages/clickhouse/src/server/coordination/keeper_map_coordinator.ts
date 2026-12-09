import type {
  ClaimOptions,
  ClaimOutcome,
  Coordinator,
  CoordinatorValueWrite,
  LeaseOptions,
  LeaseOutcome,
} from '@noemata/std/coordination/coordinator.ts';
import {
  assertValidLeaseFloors,
  assertValidRetention,
  assertValidTtl,
  throwIfAborted,
} from '@noemata/std/coordination/coordinator.ts';
import {
  CoordinationNotInitializedError,
  CoordinatorPartialWriteError,
} from '@noemata/std/coordination/coordination_errors.ts';
import { ensureError } from '@noemata/std/error.ts';
import { mapConcurrent } from '@noemata/std/map_concurrent.ts';
import { withActiveSpan } from '@noemata/telemetry';
import { ATTR_NOEMATA_COORDINATION_KEYS } from '@noemata/telemetry/semconv';
import type { ClickHouseClientLike } from '../../shared/db/clickhouse_client_like.ts';
import {
  isDatabaseNotFoundError,
  isKeeperBadVersionError,
  isKeeperNodeExistsError,
  isTableNotFoundError,
} from '../../shared/clickhouse_errors.ts';
import { toSafeIdentifier } from '../../shared/to_safe_identifier.ts';
import {
  QUERY_PARAMETER_BATCH_CONCURRENCY,
  batchQueryParameters,
} from '../client/query_parameter_batches.ts';

/** Runs a coordination operation in a span that records how many keys it touches. */
function coordinated<T>(operation: string, keys: number, run: () => Promise<T>): Promise<T> {
  return withActiveSpan(
    `coordination.${operation}`,
    { scope: '@noemata/coordination', attributes: { [ATTR_NOEMATA_COORDINATION_KEYS]: keys } },
    run,
  );
}

export interface KeeperMapCoordinatorOptions {
  client: ClickHouseClientLike;
  /** Table-name prefix; also scopes the Keeper path. Must be a safe identifier. */
  prefix: string;
  /** Database the coordination table lives in (scopes the Keeper path per worktree). */
  database: string;
}

/**
 * Per-statement settings. `async_insert: 0` is **mandatory** on the strict
 * INSERT: a batched flush evaluates a strict-mode INSERT's "Node exists"
 * precondition once for the whole block, letting concurrent creators all
 * observe success. Turning it off makes each INSERT its own synchronous
 * Keeper transaction. `mutations_sync` makes the CAS UPDATE awaitable.
 */
const STRICT_INSERT = { async_insert: 0, keeper_map_strict_mode: 1 } as const;
const STRICT_UPDATE = { keeper_map_strict_mode: 1, mutations_sync: '1' } as const;

/** How many read → decide → write rounds an op runs before conceding to the winner. */
const MAX_ATTEMPTS = 3;

interface CoordinationRow {
  key: string;
  value: string;
}

interface ClaimRow {
  value: string;
  expires_at: number;
}

interface LeaseRow {
  /** `null` after a release — the row survives so the fencing seq does. */
  holder: string | null;
  seq: number;
  expires_at: number;
}

/** One lease row's compare-and-set, with the key it answers for and the seq it grants. */
interface LeaseWrite {
  key: string;
  rowKey: string;
  expect: string;
  next: string;
  seq: number;
}

/**
 * {@link Coordinator} backed by the ClickHouse `KeeperMap` table engine — a
 * linearizable key/value store over ClickHouse Keeper, reached through the
 * same SQL connection everything else uses (no separate ZooKeeper client).
 * Requires Keeper to be configured on the server.
 *
 * Claims and leases are JSON rows under a per-kind key prefix, mutated with
 * the strict-mode protocol: create-if-absent is a strict INSERT (a lost race
 * surfaces as "Node exists"); every state change is a compare-and-set `ALTER …
 * UPDATE` on the exact prior serialized row, znode-version-checked, followed
 * by a read-after — because a stale-predicate UPDATE silently no-ops and
 * reports no applied-row count, the read is what decides won versus lost.
 * TTLs are wall-clock values judged by readers, so instances sharing a
 * coordinator must have reasonably synchronized clocks. Rows outlive release
 * and expiry (a lease's fencing seq must survive both) until {@link sweep} or
 * {@link unclaim} drops them.
 *
 * The caller's signal reaches every statement as the client's `abort_signal`,
 * normalized here from the contract's `AbortSignal | null`.
 */
export class KeeperMapCoordinator implements Coordinator {
  private readonly client: ClickHouseClientLike;
  private readonly database: string;
  private readonly table: string;
  private readonly qualifiedTable: string;
  private readonly keeperPath: string;

  constructor(options: KeeperMapCoordinatorOptions) {
    this.client = options.client;
    this.database = toSafeIdentifier(options.database, 'database');
    this.table = `${toSafeIdentifier(options.prefix, 'table')}_coordination`;
    this.qualifiedTable = `${this.database}.${this.table}`;
    // Stable per (database, prefix), so writers to one deployment share a
    // znode tree while worktree-scoped databases stay isolated.
    this.keeperPath = `/${this.database}/${this.table}`;
  }

  claim(key: string, value: string, options: ClaimOptions): Promise<ClaimOutcome> {
    return coordinated('claim', 1, async () => {
      const outcomes = await this.claimManyUnder([{ key, value }], options);
      return outcomes.get(key)!;
    });
  }

  claimMany(
    claims: ReadonlyArray<{ key: string; value: string }>,
    options: ClaimOptions,
  ): Promise<Map<string, ClaimOutcome>> {
    return coordinated('claim_many', claims.length, () => this.claimManyUnder(claims, options));
  }

  async readValues(
    keys: readonly string[],
    signal: AbortSignal | null,
  ): Promise<Map<string, string>> {
    const rows = await this.readRawMany(
      keys.map((key) => `r:${key}`),
      signal,
    );
    return new Map([...rows].map(([key, value]) => [key.slice(2), value]));
  }

  async listValues(prefix: string, signal: AbortSignal | null): Promise<Map<string, string>> {
    throwIfAborted(signal);
    const rows = await this.withTable(() =>
      this.client
        .query({
          query: `SELECT key, value FROM ${this.qualifiedTable} WHERE startsWith(key, {prefix:String})`,
          format: 'JSONEachRow',
          query_params: { prefix: `r:${prefix}` },
          abort_signal: signal ?? undefined,
        })
        .then((result) => result.json<CoordinationRow>()),
    );
    return new Map(rows.map(({ key, value }) => [key.slice(2), value]));
  }

  async compareAndSwap(
    writes: readonly CoordinatorValueWrite[],
    signal: AbortSignal | null,
  ): Promise<Set<string>> {
    throwIfAborted(signal);
    const unique = new Map<string, CoordinatorValueWrite>();
    for (const write of writes) {
      if (unique.has(write.key)) {
        throw new RangeError(`Duplicate value key: ${write.key}`);
      }
      unique.set(write.key, write);
    }
    const landed = new Set<string>();
    let creating = writes.filter((write) => write.expectedHash === null);
    for (let attempt = 0; attempt < MAX_ATTEMPTS && creating.length > 0; attempt++) {
      try {
        await this.insertStrictMany(
          creating.map(({ key, value }) => ({ key: `r:${key}`, value })),
          signal,
        );
        for (const { key } of creating) {
          landed.add(key);
        }
        break;
      } catch (error) {
        if (!isKeeperNodeExistsError(error)) {
          throw error;
        }
        const current = await this.readRawMany(
          creating.map(({ key }) => `r:${key}`),
          signal,
        );
        creating = creating.filter(({ key }) => !current.has(`r:${key}`));
      }
    }
    const updates = writes.flatMap(({ key, expectedHash, value }) =>
      expectedHash === null ? [] : [{ rowKey: `r:${key}`, expect: expectedHash, next: value }],
    );
    if (updates.length > 0) {
      const settled = await this.casUpdateManySettled(updates, signal, 'hash');
      for (const key of settled.landed) {
        landed.add(key.slice(2));
      }
      if (settled.failure !== null) {
        throw landed.size === 0
          ? settled.failure
          : new CoordinatorPartialWriteError(landed, { cause: settled.failure });
      }
    }
    return landed;
  }

  /**
   * Every key read in one statement, every free key created in one strict
   * INSERT: two statements for a whole batch where one-at-a-time claiming
   * would be two per key.
   *
   * The strict INSERT's "Node exists" precondition is evaluated for the block
   * as a whole, so a single contended key fails the write for all of them.
   * That is what the retry loop is for — the next pass re-reads, drops
   * whoever is now held, and tries the rest. Expired keys take over through a
   * per-key compare-and-set, since each needs its own predicate; that path is
   * rare by construction, a claim outliving its TTL.
   */
  private async claimManyUnder(
    claims: ReadonlyArray<{ key: string; value: string }>,
    options: ClaimOptions,
  ): Promise<Map<string, ClaimOutcome>> {
    throwIfAborted(options.signal);
    assertValidTtl(options.ttlMs);
    const { signal } = options;
    const outcomes = new Map<string, ClaimOutcome>();
    if (claims.length === 0) {
      return outcomes;
    }
    // One entry per distinct key, first value wins — the outcome map has one
    // slot per key, so a repeated key is one question however often it is
    // asked.
    const wanted = new Map<string, string>();
    for (const { key, value } of claims) {
      if (!wanted.has(key)) {
        wanted.set(key, value);
      }
    }

    let outstanding = [...wanted.keys()];
    for (let attempt = 0; attempt < MAX_ATTEMPTS && outstanding.length > 0; attempt++) {
      const rows = await this.readRawMany(
        outstanding.map((key) => `c:${key}`),
        signal,
      );
      const now = Date.now();
      const free: string[] = [];
      const expired: string[] = [];
      for (const key of outstanding) {
        const raw = rows.get(`c:${key}`);
        if (raw === undefined) {
          free.push(key);
          continue;
        }
        const current = JSON.parse(raw) as ClaimRow;
        if (current.expires_at > now) {
          outcomes.set(key, { lost: { current: current.value } });
          continue;
        }
        expired.push(key);
      }

      const stillOutstanding: string[] = [];
      if (free.length > 0) {
        try {
          await this.insertStrictMany(
            free.map((key) => ({
              key: `c:${key}`,
              value: serializeClaim({
                value: wanted.get(key)!,
                expires_at: Date.now() + options.ttlMs,
              }),
            })),
            signal,
          );
          for (const key of free) {
            outcomes.set(key, { won: {} });
          }
        } catch (error) {
          if (!isKeeperNodeExistsError(error)) {
            throw error;
          }
          // At least one of them was created between the read and the
          // insert; the error does not say which.
          stillOutstanding.push(...free);
        }
      }
      await Promise.all(
        expired.map(async (key) => {
          const raw = rows.get(`c:${key}`)!;
          const next = serializeClaim({
            value: wanted.get(key)!,
            expires_at: Date.now() + options.ttlMs,
          });
          if (await this.casUpdate(`c:${key}`, raw, next, signal)) {
            outcomes.set(key, { won: {} });
          } else {
            stillOutstanding.push(key);
          }
        }),
      );
      outstanding = stillOutstanding;
    }

    await this.answerRemaining<ClaimRow, ClaimOutcome>(
      'c',
      outstanding,
      signal,
      outcomes,
      (live) => ({
        lost: { current: live?.value ?? null },
      }),
    );
    return outcomes;
  }

  unclaim(key: string, value: string, signal: AbortSignal | null): Promise<void> {
    return coordinated('unclaim', 1, () => this.unclaimManyUnder([{ key, value }], signal));
  }

  unclaimMany(
    claims: ReadonlyArray<{ key: string; value: string }>,
    signal: AbortSignal | null,
  ): Promise<void> {
    return coordinated('unclaim_many', claims.length, () => this.unclaimManyUnder(claims, signal));
  }

  /**
   * Removes claims whose stored values still match the requested values.
   * Reads and deletes run once per parameter batch. A strict-mode conflict
   * retries only the affected batch; claims expire after their TTL if retries
   * run out.
   */
  private async unclaimManyUnder(
    claims: ReadonlyArray<{ key: string; value: string }>,
    signal: AbortSignal | null,
  ): Promise<void> {
    throwIfAborted(signal);
    let outstanding = [...claims];
    for (let attempt = 0; attempt < MAX_ATTEMPTS && outstanding.length > 0; attempt++) {
      const rows = await this.readRawMany(
        outstanding.map(({ key }) => `c:${key}`),
        signal,
      );
      const held = outstanding.flatMap((claim) => {
        const raw = rows.get(`c:${claim.key}`);
        if (raw === undefined || (JSON.parse(raw) as ClaimRow).value !== claim.value) {
          return [];
        }
        return [{ claim, rowKey: `c:${claim.key}`, raw }];
      });
      if (held.length === 0) {
        return;
      }
      // Run strict mutations sequentially. Retry conflicted batches on the
      // next pass; successful batches remain applied.
      outstanding = [];
      for (const batch of batchQueryParameters(held, (row) => ({
        keys: row.rowKey,
        values: row.raw,
      }))) {
        try {
          await this.withTable(() =>
            this.client.command({
              // Pairs, not tuples: the driver renders an array of arrays as
              // `[['k','v']]`, which is not the `[('k','v')]` a
              // `Array(Tuple(...))` parameter has to be. Two String arrays hold
              // the pairing through the key's own position instead, which the
              // keys being distinct makes exact. `key IN` keeps the mutation
              // bounded to those keys rather than a scan of the table.
              query: `ALTER TABLE ${this.qualifiedTable} DELETE WHERE
              key IN {keys:Array(String)}
              AND {values:Array(String)}[indexOf({keys:Array(String)}, key)] = value`,
              query_params: batch.parameters,
              clickhouse_settings: STRICT_UPDATE,
              abort_signal: signal ?? undefined,
            }),
          );
        } catch (error) {
          if (!isKeeperBadVersionError(error)) {
            throw error;
          }
          outstanding.push(...batch.items.map((row) => row.claim));
        }
      }
    }
  }

  lease(key: string, holder: string, options: LeaseOptions): Promise<LeaseOutcome> {
    return coordinated('lease', 1, async () => {
      const outcomes = await this.leaseManyUnder([key], holder, options);
      return outcomes.get(key)!;
    });
  }

  leaseMany(
    keys: readonly string[],
    holder: string,
    options: LeaseOptions,
  ): Promise<Map<string, LeaseOutcome>> {
    return coordinated('lease_many', keys.length, () => this.leaseManyUnder(keys, holder, options));
  }

  /**
   * Every key read in one statement, then three writes at most: absent keys
   * created in one strict INSERT, the holder's own live tenures renewed in
   * one multi-row compare-and-set, and expired or released tenures taken
   * over in another. Renewals and takeovers stay in separate mutations: a
   * strict-mode mutation fails as a whole when one of its rows moves inside
   * its own window, and takeovers are the contended writes, so a rival's
   * takeover must never cost the holder its renewals. A write that misses
   * (a create that collides, a row that moved) goes back around: the next
   * pass re-reads and re-judges it, and a key another holder won meanwhile
   * answers lost.
   */
  private async leaseManyUnder(
    keys: readonly string[],
    holder: string,
    options: LeaseOptions,
  ): Promise<Map<string, LeaseOutcome>> {
    const started: string[] = [];
    try {
      return await this.leaseManyStarting(keys, holder, options, started);
    } catch (error) {
      // The caller receives no outcome, so the tenures this call started are
      // released. The caller's signal may be the reason for the failure, so
      // the release ignores it. A tenure that stays held expires with its TTL.
      await this.releaseManyUnder(started, holder, null).catch(() => {});
      throw error;
    }
  }

  /** {@link leaseManyUnder}; adds each key whose new tenure it starts to `started`. */
  private async leaseManyStarting(
    keys: readonly string[],
    holder: string,
    options: LeaseOptions,
    started: string[],
  ): Promise<Map<string, LeaseOutcome>> {
    throwIfAborted(options.signal);
    assertValidTtl(options.ttlMs);
    assertValidLeaseFloors(options.minimumSeq);
    const { signal } = options;
    const outcomes = new Map<string, LeaseOutcome>();
    let outstanding = [...new Set(keys)];
    for (let attempt = 0; attempt < MAX_ATTEMPTS && outstanding.length > 0; attempt++) {
      const rows = await this.readRawMany(
        outstanding.map((key) => `l:${key}`),
        signal,
      );
      const now = Date.now();
      const creates: Array<{ key: string; row: CoordinationRow; seq: number }> = [];
      const renewals: LeaseWrite[] = [];
      const takeovers: LeaseWrite[] = [];
      for (const key of outstanding) {
        const floor = options.minimumSeq?.get(key) ?? 1;
        const rowKey = `l:${key}`;
        const raw = rows.get(rowKey);
        if (raw === undefined) {
          creates.push({
            key,
            seq: floor,
            row: {
              key: rowKey,
              value: serializeLease({ holder, seq: floor, expires_at: now + options.ttlMs }),
            },
          });
          continue;
        }
        const current = JSON.parse(raw) as LeaseRow;
        const live = current.holder !== null && current.expires_at > now;
        if (live && current.holder !== holder) {
          outcomes.set(key, { lost: { holder: current.holder } });
          continue;
        }
        // A renewal extends the tenure; anything else starts a new one.
        const seq = Math.max(live ? current.seq : current.seq + 1, floor);
        const write: LeaseWrite = {
          key,
          rowKey,
          expect: raw,
          next: serializeLease({ holder, seq, expires_at: now + options.ttlMs }),
          seq,
        };
        (live ? renewals : takeovers).push(write);
      }

      const missed: string[] = [];
      if (creates.length > 0) {
        try {
          await this.insertStrictMany(
            creates.map(({ row }) => row),
            signal,
          );
          for (const { key, seq } of creates) {
            outcomes.set(key, { held: { seq } });
            started.push(key);
          }
        } catch (error) {
          if (!isKeeperNodeExistsError(error)) {
            throw error;
          }
          missed.push(...creates.map(({ key }) => key));
        }
      }
      if (renewals.length > 0) {
        const landed = await this.casUpdateMany(renewals, signal);
        for (const renewal of renewals) {
          if (landed.has(renewal.rowKey)) {
            outcomes.set(renewal.key, { held: { seq: renewal.seq } });
          } else {
            missed.push(renewal.key);
          }
        }
      }
      if (takeovers.length > 0) {
        const { landed, failure } = await this.casUpdateManySettled(takeovers, signal);
        for (const takeover of takeovers) {
          if (landed.has(takeover.rowKey)) {
            started.push(takeover.key);
          }
        }
        if (failure !== null) {
          throw failure;
        }
        for (const takeover of takeovers) {
          if (landed.has(takeover.rowKey)) {
            outcomes.set(takeover.key, { held: { seq: takeover.seq } });
          } else {
            missed.push(takeover.key);
          }
        }
      }
      outstanding = missed;
    }

    await this.answerRemaining<LeaseRow, LeaseOutcome>(
      'l',
      outstanding,
      signal,
      outcomes,
      (live) => ({
        lost: { holder: live?.holder ?? null },
      }),
    );
    return outcomes;
  }

  release(key: string, holder: string, signal: AbortSignal | null): Promise<void> {
    return coordinated('release', 1, () => this.releaseManyUnder([key], holder, signal));
  }

  releaseMany(keys: readonly string[], holder: string, signal: AbortSignal | null): Promise<void> {
    return coordinated('release_many', keys.length, () =>
      this.releaseManyUnder(keys, holder, signal),
    );
  }

  /**
   * One read and one multi-row compare-and-set for the whole set; the seq
   * survives, only the holder and liveness change. A row that moved (a
   * takeover already superseded this holder) fails the mutation for every
   * row in it, so the next pass re-reads, drops what is no longer held, and
   * releases the rest. Running out of passes costs nothing worse than the
   * TTL: a release never sent and one cut short expire the same way.
   */
  private async releaseManyUnder(
    keys: readonly string[],
    holder: string,
    signal: AbortSignal | null,
  ): Promise<void> {
    throwIfAborted(signal);
    let outstanding = [...new Set(keys)];
    for (let attempt = 0; attempt < MAX_ATTEMPTS && outstanding.length > 0; attempt++) {
      const rows = await this.readRawMany(
        outstanding.map((key) => `l:${key}`),
        signal,
      );
      const now = Date.now();
      const held = outstanding.flatMap((key): LeaseWrite[] => {
        const rowKey = `l:${key}`;
        const raw = rows.get(rowKey);
        if (raw === undefined) {
          return [];
        }
        const current = JSON.parse(raw) as LeaseRow;
        if (current.holder !== holder) {
          return [];
        }
        return [
          {
            key,
            rowKey,
            expect: raw,
            next: serializeLease({ holder: null, seq: current.seq, expires_at: now }),
            seq: current.seq,
          },
        ];
      });
      if (held.length === 0) {
        return;
      }
      const landed = await this.casUpdateMany(held, signal);
      outstanding = held.filter((write) => !landed.has(write.rowKey)).map((write) => write.key);
    }
  }

  read(keys: readonly string[], signal: AbortSignal | null): Promise<Map<string, string>> {
    return coordinated('read', keys.length, () => this.readUnder(keys, signal));
  }

  private async readUnder(
    keys: readonly string[],
    signal: AbortSignal | null,
  ): Promise<Map<string, string>> {
    throwIfAborted(signal);
    const rows = await this.readRawMany(
      keys.map((key) => `c:${key}`),
      signal,
    );
    const result = new Map<string, string>();
    const now = Date.now();
    for (const key of keys) {
      const raw = rows.get(`c:${key}`);
      if (raw === undefined) {
        continue;
      }
      const claim = JSON.parse(raw) as ClaimRow;
      if (claim.expires_at > now) {
        result.set(key, claim.value);
      }
    }
    return result;
  }

  /**
   * Out of attempts: answer every key still outstanding from what its row
   * looks like now — the live row for a loss that can name its winner,
   * `null` for a row absent or expired in the gap.
   */
  private async answerRemaining<Row extends { expires_at: number }, Outcome>(
    prefix: 'c' | 'l',
    outstanding: readonly string[],
    signal: AbortSignal | null,
    outcomes: Map<string, Outcome>,
    lost: (live: Row | null) => Outcome,
  ): Promise<void> {
    if (outstanding.length === 0) {
      return;
    }
    const rows = await this.readRawMany(
      outstanding.map((key) => `${prefix}:${key}`),
      signal,
    );
    const now = Date.now();
    for (const key of outstanding) {
      const raw = rows.get(`${prefix}:${key}`);
      const final = raw ? (JSON.parse(raw) as Row) : null;
      outcomes.set(key, lost(final && final.expires_at > now ? final : null));
    }
  }

  sweep(retainMs: number, signal: AbortSignal | null): Promise<number> {
    return coordinated('sweep', 0, () => this.sweepUnder(retainMs, signal));
  }

  private async sweepUnder(retainMs: number, signal: AbortSignal | null): Promise<number> {
    throwIfAborted(signal);
    assertValidRetention(retainMs);
    const cutoff = Date.now() - retainMs;
    // Mutations report no applied-row count, so the number removed is the
    // difference between two counts over the same horizon. Approximate under
    // concurrency, which is fine for a housekeeping metric; correctness never
    // reads swept state. A concurrent CAS reviving a row mid-mutation
    // surfaces as a strict-mode version conflict — benign, the next pass
    // retries — and the recount then reports what actually went.
    const before = await this.countExpired(cutoff, signal);
    if (before === 0) {
      return 0;
    }
    try {
      await this.withTable(() =>
        this.client.command({
          query: `ALTER TABLE ${this.qualifiedTable} DELETE WHERE NOT startsWith(key, 'r:') AND JSONExtractUInt(value, 'expires_at') <= {cutoff:UInt64}`,
          query_params: { cutoff },
          clickhouse_settings: STRICT_UPDATE,
          abort_signal: signal ?? undefined,
        }),
      );
    } catch (error) {
      if (!isKeeperBadVersionError(error)) {
        throw error;
      }
    }
    const after = await this.countExpired(cutoff, signal);
    return Math.max(0, before - after);
  }

  private async countExpired(cutoff: number, signal: AbortSignal | null): Promise<number> {
    const rows = await this.withTable(() =>
      this.client
        .query({
          query: `SELECT count() AS c FROM ${this.qualifiedTable} WHERE NOT startsWith(key, 'r:') AND JSONExtractUInt(value, 'expires_at') <= {cutoff:UInt64}`,
          format: 'JSONEachRow',
          query_params: { cutoff },
          abort_signal: signal ?? undefined,
        })
        .then((rs) => rs.json<{ c: string | number }>()),
    );
    return Number(rows[0]?.c ?? 0);
  }

  /** Compare-and-set one row — {@link casUpdateMany} for a single write. */
  private async casUpdate(
    rowKey: string,
    expect: string,
    next: string,
    signal: AbortSignal | null,
  ): Promise<boolean> {
    const landed = await this.casUpdateMany([{ rowKey, expect, next }], signal);
    return landed.has(rowKey);
  }

  /**
   * Rewrites rows whose current values match `expect`, using one mutation per
   * parameter batch. The three String arrays pair each key with its expected
   * and next values. `compare` selects whether `expect` contains the serialized
   * row or its lowercase hexadecimal SHA-256 hash. Returns keys whose read-after
   * values match the requested next values. A stale predicate leaves its row
   * unchanged. If a row changes during a strict mutation, that batch fails
   * without applying updates. Other batch failures throw; earlier batches may
   * already have applied.
   */
  private async casUpdateMany(
    writes: ReadonlyArray<{ rowKey: string; expect: string; next: string }>,
    signal: AbortSignal | null,
  ): Promise<Set<string>> {
    const { landed, failure } = await this.casUpdateManySettled(writes, signal);
    if (failure !== null) {
      throw failure;
    }
    return landed;
  }

  /**
   * {@link casUpdateMany} for a caller that acts on the rows written before a
   * failure. `failure` is the error of a batch that failed for a reason other
   * than a version conflict; no later batch runs. `landed` then holds the row
   * keys the read-after confirmed, and is empty when that read failed too.
   */
  private async casUpdateManySettled(
    writes: ReadonlyArray<{ rowKey: string; expect: string; next: string }>,
    signal: AbortSignal | null,
    compare: 'value' | 'hash' = 'value',
  ): Promise<{ landed: Set<string>; failure: Error | null }> {
    const current = compare === 'hash' ? 'lower(hex(SHA256(value)))' : 'value';
    let failure: Error | null = null;
    for (const batch of batchQueryParameters(writes, (write) => ({
      keys: write.rowKey,
      values: write.next,
      expects: write.expect,
    }))) {
      try {
        await this.withTable(() =>
          this.client.command({
            query: `ALTER TABLE ${this.qualifiedTable} UPDATE value = {values:Array(String)}[indexOf({keys:Array(String)}, key)]
              WHERE key IN {keys:Array(String)}
              AND ${current} = {expects:Array(String)}[indexOf({keys:Array(String)}, key)]`,
            query_params: batch.parameters,
            clickhouse_settings: STRICT_UPDATE,
            abort_signal: signal ?? undefined,
          }),
        );
      } catch (error) {
        if (!isKeeperBadVersionError(error)) {
          failure = ensureError(error);
          break;
        }
      }
    }
    const rowKeys = writes.map((write) => write.rowKey);
    // After a failure the caller's signal may be the reason, so the read-after ignores it.
    const after =
      failure === null
        ? await this.readRawMany(rowKeys, signal)
        : await this.readRawMany(rowKeys, null).catch(() => new Map<string, string>());
    return {
      landed: new Set(
        writes
          .filter((write) => after.get(write.rowKey) === write.next)
          .map((write) => write.rowKey),
      ),
      failure,
    };
  }

  /**
   * Create every row or none: strict mode evaluates its "Node exists"
   * precondition once for the block, so a single key already present throws
   * for all of them and the caller re-reads to find out which.
   */
  private async insertStrictMany(
    rows: ReadonlyArray<CoordinationRow>,
    signal: AbortSignal | null,
  ): Promise<void> {
    if (rows.length === 0) {
      return;
    }
    await this.withTable(() =>
      this.client.insert({
        table: this.qualifiedTable,
        format: 'JSONEachRow',
        values: [...rows],
        clickhouse_settings: STRICT_INSERT,
        abort_signal: signal ?? undefined,
      }),
    );
  }

  private async readRaw(rowKey: string, signal: AbortSignal | null): Promise<string | null> {
    const rows = await this.readRawMany([rowKey], signal);
    return rows.get(rowKey) ?? null;
  }

  /**
   * Reads named rows in one statement per parameter batch. The returned map
   * omits absent keys.
   */
  private async readRawMany(
    rowKeys: readonly string[],
    signal: AbortSignal | null,
  ): Promise<Map<string, string>> {
    throwIfAborted(signal);
    if (rowKeys.length === 0) {
      return new Map();
    }
    const batches = await this.withTable(() =>
      mapConcurrent(
        batchQueryParameters(rowKeys, (rowKey) => ({ keys: rowKey })),
        QUERY_PARAMETER_BATCH_CONCURRENCY,
        (batch) =>
          this.client
            .query({
              query: `SELECT key, value FROM ${this.qualifiedTable} WHERE key IN {keys:Array(String)}`,
              format: 'JSONEachRow',
              query_params: batch.parameters,
              abort_signal: signal ?? undefined,
            })
            .then((rs) => rs.json<CoordinationRow>()),
      ),
    );
    const rows = batches.flat();
    return new Map(rows.map((row) => [row.key, row.value]));
  }

  /**
   * Maps a missing table or database to {@link CoordinationNotInitializedError}.
   * The coordinator never creates its table: {@link ensureSchema} runs from
   * `noemata config`, with the operator's credentials.
   */
  private async withTable<T>(callback: () => Promise<T>): Promise<T> {
    try {
      return await callback();
    } catch (error) {
      if (isTableNotFoundError(error) || isDatabaseNotFoundError(error)) {
        throw new CoordinationNotInitializedError(this.qualifiedTable, { cause: error });
      }
      throw error;
    }
  }

  /**
   * Creates the database and the coordination table, whose KeeperMap engine
   * creates the znode tree at the Keeper path, where the table does not exist
   * yet. An existing table is left alone without DDL, so a rerun needs no
   * `CREATE` grant: ClickHouse checks the grant of `CREATE … IF NOT EXISTS`
   * before it checks existence. Initializations that race run the idempotent
   * DDL unprotected, since no claim can guard the table that holds claims.
   */
  async ensureSchema(signal: AbortSignal): Promise<void> {
    const existing = await this.client
      .query({
        query:
          'SELECT count() AS c FROM system.tables WHERE database = {database:String} AND name = {table:String}',
        format: 'JSONEachRow',
        query_params: { database: this.database, table: this.table },
        abort_signal: signal,
      })
      .then((result) => result.json<{ c: string | number }>());
    if (Number(existing[0]?.c ?? 0) > 0) {
      return;
    }
    await this.client.command({
      query: `CREATE DATABASE IF NOT EXISTS ${this.database}`,
      abort_signal: signal,
    });
    await this.client.command({
      query: `CREATE TABLE IF NOT EXISTS ${this.qualifiedTable}
(
  key   String,
  value String
)
ENGINE = KeeperMap('${this.keeperPath}')
PRIMARY KEY key`,
      abort_signal: signal,
    });
  }
}

function serializeClaim(row: ClaimRow): string {
  return JSON.stringify({ value: row.value, expires_at: row.expires_at });
}

function serializeLease(row: LeaseRow): string {
  return JSON.stringify({ holder: row.holder, seq: row.seq, expires_at: row.expires_at });
}
