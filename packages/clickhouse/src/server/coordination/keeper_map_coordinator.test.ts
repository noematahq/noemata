import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { ClickHouseError } from '@clickhouse/client';
import { runCoordinatorContractTests } from '@noemata/std/coordination/coordinator_test_suite.ts';
import {
  CoordinationNotInitializedError,
  CoordinatorPartialWriteError,
} from '@noemata/std/coordination/coordination_errors.ts';
import type { ClickHouseClientLike } from '../../shared/db/clickhouse_client_like.ts';
import { KEEPER_EXCEPTION, TABLE_NOT_FOUND } from '../../shared/clickhouse_errors.ts';
import {
  HTTP_MAX_FIELD_VALUE_SIZE,
  largestArrayParameterBytes,
} from '../client/testing/array_parameter_bytes.ts';
import { KeeperMapCoordinator } from './keeper_map_coordinator.ts';
import {
  WIDE_COORDINATOR_CALLS,
  runWideCoordinatorCalls,
} from './testing/wide_coordinator_calls.ts';

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * In-memory KeeperMap emulator for strict-mode tests. A strict INSERT on an
 * existing key throws `Node exists`. A CAS `ALTER … UPDATE` with a stale
 * predicate leaves the row unchanged without reporting an affected-row count.
 * `onBeforeCas` interleaves a write between a coordinator's read and CAS.
 */
class KeeperMapEmulator {
  readonly rows = new Map<string, string>();
  /** Runs between a coordinator's read and its compare-and-set. */
  onBeforeCas: (() => void) | null = null;
  /** Runs between a coordinator's read and its strict insert. */
  onBeforeInsert: (() => void) | null = null;
  /** Runs between a multi-row mutation's scan and write to simulate a version conflict. */
  onBeforeMutationWrite: (() => void) | null = null;
  /** Every statement issued, so a test can assert what a batch costs. */
  statements = 0;
  /** URL-encoded size of the largest array parameter sent by any statement. */
  largestArrayParameter = 0;
  /** Number of keys named by each multi-row mutation, in statement order. */
  mutationKeys: number[] = [];
  /** Whether the coordination table exists; a `CREATE TABLE` creates it. */
  tableExists = true;
  /** Every `CREATE` statement issued. */
  ddl = 0;

  /** Throws the ClickHouse missing-table error when the table does not exist. */
  private assertTable(): void {
    if (!this.tableExists) {
      throw new ClickHouseError({
        code: TABLE_NOT_FOUND,
        message: 'Table default.noemata_coordination does not exist',
        type: 'UNKNOWN_TABLE',
      });
    }
  }

  readonly client = {
    insert: async (options: { values: unknown; clickhouse_settings?: Record<string, unknown> }) => {
      this.statements += 1;
      this.assertTable();
      this.onBeforeInsert?.();
      const rows = options.values as Array<{ key: string; value: string }>;
      const strict = options.clickhouse_settings?.keeper_map_strict_mode === 1;
      // One Keeper multi for the block: a single existing key creates nothing.
      const clash = strict ? rows.find((row) => this.rows.has(row.key)) : undefined;
      if (clash) {
        throw new ClickHouseError({
          code: KEEPER_EXCEPTION,
          message: `Coordination error: Node exists (path: ${clash.key})`,
          type: 'KEEPER_EXCEPTION',
        });
      }
      for (const row of rows) {
        this.rows.set(row.key, row.value);
      }
      return {} as never;
    },
    command: async (options: { query: string; query_params?: Record<string, unknown> }) => {
      this.statements += 1;
      this.recordParameters(options.query_params);
      if (Array.isArray(options.query_params?.keys)) {
        this.mutationKeys.push(options.query_params.keys.length);
      }
      if (options.query.startsWith('CREATE TABLE')) {
        this.tableExists = true;
      }
      if (options.query.startsWith('CREATE')) {
        this.ddl += 1;
        return {} as never;
      }
      this.assertTable();
      if (options.query.includes('UPDATE value =') && 'keys' in (options.query_params ?? {})) {
        this.onBeforeCas?.();
        // The multi-row CAS pairs keys with expected and new rows by position.
        // A stale predicate leaves a row unchanged. A matching row that moves
        // before the write causes a version conflict and applies no updates.
        const params = options.query_params as {
          keys: string[];
          values: string[];
          expects: string[];
        };
        // Value writes compare SHA-256 hashes; claims and leases compare rows.
        const comparable = options.query.includes('SHA256(value)') ? sha256 : (row: string) => row;
        const matched = params.keys.flatMap((key, index) => {
          const row = this.rows.get(key);
          return row !== undefined && comparable(row) === params.expects[index]
            ? [{ key, expect: row, next: params.values[index]! }]
            : [];
        });
        this.onBeforeMutationWrite?.();
        this.throwIfMoved(matched);
        for (const { key, next } of matched) {
          this.rows.set(key, next);
        }
        return {} as never;
      }
      if (options.query.includes('UPDATE value =')) {
        this.onBeforeCas?.();
        const params = options.query_params as { value: string; key: string; expect: string };
        const current = this.rows.get(params.key);
        if (current === params.expect) {
          this.rows.set(params.key, params.value);
        }
        // A stale predicate matches no row and reports no affected rows. The
        // coordinator uses a read-after to determine which writes landed.
        return {} as never;
      }
      if (options.query.includes('DELETE WHERE') && options.query.includes('indexOf(')) {
        // The unclaim predicate pairs keys with expected rows by position. A
        // stale predicate leaves a row untouched. A matching row that moves
        // before the write causes a version conflict.
        const params = options.query_params as { keys: string[]; values: string[] };
        const matched = params.keys.flatMap((key, index) =>
          this.rows.get(key) === params.values[index]
            ? [{ key, expect: params.values[index]! }]
            : [],
        );
        this.onBeforeMutationWrite?.();
        this.throwIfMoved(matched);
        for (const { key } of matched) {
          this.rows.delete(key);
        }
        return {} as never;
      }
      if (options.query.includes('DELETE WHERE')) {
        const cutoff = (options.query_params as { cutoff: number }).cutoff;
        for (const [key, value] of this.rows) {
          if (
            !key.startsWith('r:') &&
            (JSON.parse(value) as { expires_at: number }).expires_at <= cutoff
          ) {
            this.rows.delete(key);
          }
        }
        return {} as never;
      }
      throw new Error(`Emulator: unexpected command ${options.query}`);
    },
    query: async (options: { query: string; query_params?: Record<string, unknown> }) => {
      this.statements += 1;
      this.recordParameters(options.query_params);
      if (options.query.includes('system.tables')) {
        return { json: async () => [{ c: this.tableExists ? 1 : 0 }] } as never;
      }
      this.assertTable();
      if (options.query.includes('count()')) {
        const cutoff = (options.query_params as { cutoff: number }).cutoff;
        const c = [...this.rows].filter(
          ([key, value]) =>
            !key.startsWith('r:') &&
            (JSON.parse(value) as { expires_at: number }).expires_at <= cutoff,
        ).length;
        return { json: async () => [{ c }] } as never;
      }
      const params = options.query_params as { key?: string; keys?: string[]; prefix?: string };
      if (params.prefix !== undefined) {
        const prefix = params.prefix;
        const listed = [...this.rows].flatMap(([key, value]) =>
          key.startsWith(prefix) ? [{ key, value }] : [],
        );
        return { json: async () => listed } as never;
      }
      const keys = params.keys ?? (params.key !== undefined ? [params.key] : []);
      const rows = keys.flatMap((key) => {
        const value = this.rows.get(key);
        return value === undefined ? [] : [{ key, value }];
      });
      return { json: async () => rows } as never;
    },
    exec: async () => ({}) as never,
    ping: async () => ({ success: true }) as never,
    close: async () => {},
  } as unknown as ClickHouseClientLike;

  private recordParameters(parameters: Record<string, unknown> | undefined): void {
    this.largestArrayParameter = Math.max(
      this.largestArrayParameter,
      largestArrayParameterBytes(parameters),
    );
  }

  /** Strict mode writes a multi-row mutation as one Keeper multi with version checks: one moved row fails it whole. */
  private throwIfMoved(matched: ReadonlyArray<{ key: string; expect: string }>): void {
    if (matched.some(({ key, expect }) => this.rows.get(key) !== expect)) {
      throw new ClickHouseError({
        code: KEEPER_EXCEPTION,
        message: 'Coordination error: Bad version',
        type: 'KEEPER_EXCEPTION',
      });
    }
  }
}

function makeCoordinator() {
  const emulator = new KeeperMapEmulator();
  return {
    emulator,
    coordinator: new KeeperMapCoordinator({
      client: emulator.client,
      prefix: 'noemata',
      database: 'default',
    }),
  };
}

describe('KeeperMapCoordinator (emulated strict semantics)', () => {
  runCoordinatorContractTests({
    create: async () => {
      vi.useFakeTimers();
      return {
        coordinator: makeCoordinator().coordinator,
        advance: (ms) => {
          vi.setSystemTime(Date.now() + ms);
        },
        dispose: async () => {
          vi.useRealTimers();
        },
      };
    },
  });

  it('refuses reads and writes until ensureSchema creates the table, and never creates it itself', async () => {
    const { emulator, coordinator } = makeCoordinator();
    emulator.tableExists = false;
    // The test's lifetime; nothing aborts it.
    const signal = new AbortController().signal;
    await expect(coordinator.readValues(['head.json'], null)).rejects.toSatisfy(
      (error: unknown) =>
        CoordinationNotInitializedError.is(error) &&
        error.table === 'default.noemata_coordination' &&
        error.message.includes('noemata compose up --yes'),
    );
    await expect(
      coordinator.claim('occ', 'first', { ttlMs: 1000, signal: null }),
    ).rejects.toSatisfy(CoordinationNotInitializedError.is);
    expect(emulator.tableExists).toBe(false);

    await coordinator.ensureSchema(signal);
    expect(emulator.ddl).toBe(2);
    // A second run finds the table and issues no DDL, so it needs no CREATE grant.
    await coordinator.ensureSchema(signal);
    expect(emulator.ddl).toBe(2);
    expect(await coordinator.claim('occ', 'first', { ttlMs: 1000, signal: null })).toEqual({
      won: {},
    });
  });

  it('loses an expired-claim takeover race through the read-after', async () => {
    vi.useFakeTimers();
    try {
      const { emulator, coordinator } = makeCoordinator();
      await coordinator.claim('occ', 'first', { ttlMs: 1000, signal: null });
      vi.setSystemTime(Date.now() + 2000);

      // Between this coordinator's read and its CAS, a rival takes the key.
      let interleaved = false;
      emulator.onBeforeCas = () => {
        if (interleaved) {
          return;
        }
        interleaved = true;
        emulator.rows.set(
          'c:occ',
          JSON.stringify({ value: 'rival', expires_at: Date.now() + 60_000 }),
        );
      };

      const outcome = await coordinator.claim('occ', 'second', { ttlMs: 1000, signal: null });
      expect(outcome).toEqual({ lost: { current: 'rival' } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('loses a lease-renewal CAS race to a takeover, reporting the new holder', async () => {
    vi.useFakeTimers();
    try {
      const { emulator, coordinator } = makeCoordinator();
      const first = await coordinator.lease('run', 'me', { ttlMs: 1000, signal: null });
      expect(first).toEqual({ held: { seq: 1 } });
      vi.setSystemTime(Date.now() + 2000);

      let interleaved = false;
      emulator.onBeforeCas = () => {
        if (interleaved) {
          return;
        }
        interleaved = true;
        emulator.rows.set(
          'l:run',
          JSON.stringify({ holder: 'rival', seq: 2, expires_at: Date.now() + 60_000 }),
        );
      };

      const outcome = await coordinator.lease('run', 'me', { ttlMs: 1000, signal: null });
      expect(outcome).toEqual({ lost: { holder: 'rival' } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-judges a batched renewal that a takeover displaced, keeping the rest', async () => {
    vi.useFakeTimers();
    try {
      const { emulator, coordinator } = makeCoordinator();
      await coordinator.leaseMany(['a', 'b', 'c'], 'me', { ttlMs: 1000, signal: null });

      // Between the batch's read and its multi-row CAS, a rival takes `b`.
      let interleaved = false;
      emulator.onBeforeCas = () => {
        if (interleaved) {
          return;
        }
        interleaved = true;
        emulator.rows.set(
          'l:b',
          JSON.stringify({ holder: 'rival', seq: 2, expires_at: Date.now() + 60_000 }),
        );
      };

      const outcomes = await coordinator.leaseMany(['a', 'b', 'c'], 'me', {
        ttlMs: 1000,
        signal: null,
      });
      expect(Object.fromEntries(outcomes)).toEqual({
        a: { held: { seq: 1 } },
        b: { lost: { holder: 'rival' } },
        c: { held: { seq: 1 } },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('creates every key of a batch or none, and re-judges after a collision', async () => {
    vi.useFakeTimers();
    try {
      const { emulator, coordinator } = makeCoordinator();
      // Between the read and the strict insert a rival takes `b`: the whole
      // block fails, nothing is created, and the next pass answers `a` and
      // `c` as won rather than as held by this coordinator's own half-insert.
      let interleaved = false;
      emulator.onBeforeInsert = () => {
        if (interleaved) {
          return;
        }
        interleaved = true;
        emulator.rows.set(
          'c:b',
          JSON.stringify({ value: 'rival', expires_at: Date.now() + 60_000 }),
        );
      };
      const outcomes = await coordinator.claimMany(
        [
          { key: 'a', value: 'me' },
          { key: 'b', value: 'me' },
          { key: 'c', value: 'me' },
        ],
        { ttlMs: 1000, signal: null },
      );
      expect(Object.fromEntries(outcomes)).toEqual({
        a: { won: {} },
        b: { lost: { current: 'rival' } },
        c: { won: {} },
      });
      // read, failed insert, read, insert
      expect(emulator.statements).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('hands back the claims a version conflict kept, on the next pass', async () => {
    vi.useFakeTimers();
    try {
      const { emulator, coordinator } = makeCoordinator();
      await coordinator.claimMany(
        [
          { key: 'a', value: 'me' },
          { key: 'b', value: 'me' },
          { key: 'c', value: 'me' },
        ],
        { ttlMs: 1000, signal: null },
      );
      // `b` expires and a rival takes it over inside the delete's own window:
      // the strict delete fails whole, the next pass drops `b` and releases
      // the rest.
      let interleaved = false;
      emulator.onBeforeMutationWrite = () => {
        if (interleaved) {
          return;
        }
        interleaved = true;
        emulator.rows.set(
          'c:b',
          JSON.stringify({ value: 'rival', expires_at: Date.now() + 60_000 }),
        );
      };
      await coordinator.unclaimMany(
        [
          { key: 'a', value: 'me' },
          { key: 'b', value: 'me' },
          { key: 'c', value: 'me' },
        ],
        null,
      );
      expect(await coordinator.read(['a', 'b', 'c'], null)).toEqual(new Map([['b', 'rival']]));
    } finally {
      vi.useRealTimers();
    }
  });

  it('splits a wide batch so no array parameter exceeds the server limit', async () => {
    const { emulator, coordinator } = makeCoordinator();

    expect({
      ...(await runWideCoordinatorCalls(coordinator, null)),
      withinLimit: emulator.largestArrayParameter <= HTTP_MAX_FIELD_VALUE_SIZE,
    }).toEqual({ ...WIDE_COORDINATOR_CALLS, withinLimit: true });
  });

  describe('a wide call whose first mutation batch meets a rival', () => {
    const keys = Array.from(
      { length: 3000 },
      (unused, index) => `@frames/@pack/detections/rules/rule-${index}/.shared/schedule.json`,
    );
    const rival = keys[0]!;

    /** Runs `write` once, during the first mutation's window. */
    function duringFirstMutation(emulator: KeeperMapEmulator, write: () => void): void {
      let interleaved = false;
      emulator.onBeforeMutationWrite = () => {
        if (!interleaved) {
          interleaved = true;
          write();
        }
      };
    }

    it('unclaims the other batches and retries only the conflicted one', async () => {
      const { emulator, coordinator } = makeCoordinator();
      const claims = keys.map((key) => ({ key, value: 'me' }));
      await coordinator.claimMany(claims, { ttlMs: 60_000, signal: null });
      emulator.mutationKeys = [];
      duringFirstMutation(emulator, () => {
        emulator.rows.set(
          `c:${rival}`,
          JSON.stringify({ value: 'rival', expires_at: Date.now() + 60_000 }),
        );
      });

      await coordinator.unclaimMany(claims, null);

      const [first, ...rest] = emulator.mutationKeys;
      expect({
        remaining: await coordinator.read(keys, null),
        split: rest.length > 1,
        // The last mutation retries the first batch without the rival's key.
        retried: rest.at(-1),
        firstPass: first! + rest.slice(0, -1).reduce((sum, count) => sum + count, 0),
      }).toEqual({
        remaining: new Map([[rival, 'rival']]),
        split: true,
        retried: first! - 1,
        firstPass: keys.length,
      });
    });

    it('applies the other compare-and-set batches and reports the conflicted batch as not landed', async () => {
      const { emulator, coordinator } = makeCoordinator();
      await coordinator.compareAndSwap(
        keys.map((key) => ({ key, expectedHash: null, value: 'v0' })),
        null,
      );
      emulator.mutationKeys = [];
      duringFirstMutation(emulator, () => {
        emulator.rows.set(`r:${rival}`, 'rival');
      });

      const landed = await coordinator.compareAndSwap(
        keys.map((key) => ({ key, expectedHash: sha256('v0'), value: 'v1' })),
        null,
      );

      const values = await coordinator.readValues(keys, null);
      const [first] = emulator.mutationKeys;
      expect({
        split: emulator.mutationKeys.length > 1,
        landed: landed.size,
        conflictedBatch: keys.slice(0, first).filter((key) => landed.has(key)).length,
        rival: values.get(rival),
        unchanged: [...values.values()].filter((value) => value === 'v0').length,
        replaced: [...values.values()].filter((value) => value === 'v1').length,
      }).toEqual({
        split: true,
        landed: keys.length - first!,
        conflictedBatch: 0,
        rival: 'rival',
        unchanged: first! - 1,
        replaced: keys.length - first!,
      });
    });

    /** Makes the second subsequent mutation fail with a connection error. */
    function failSecondMutation(emulator: KeeperMapEmulator): void {
      emulator.mutationKeys = [];
      emulator.onBeforeMutationWrite = () => {
        if (emulator.mutationKeys.length === 2) {
          throw new Error('connection reset');
        }
      };
    }

    it('reports the keys written before a later compare-and-set batch fails', async () => {
      const { emulator, coordinator } = makeCoordinator();
      const [created, ...replaced] = keys;
      await coordinator.compareAndSwap(
        replaced.map((key) => ({ key, expectedHash: null, value: 'v0' })),
        null,
      );
      failSecondMutation(emulator);

      const error: unknown = await coordinator
        .compareAndSwap(
          [
            { key: created!, expectedHash: null, value: 'v1' },
            ...replaced.map((key) => ({ key, expectedHash: sha256('v0'), value: 'v1' })),
          ],
          null,
        )
        .catch((thrown: unknown) => thrown);

      emulator.onBeforeMutationWrite = null;
      const values = await coordinator.readValues(keys, null);
      const written = keys.filter((key) => values.get(key) === 'v1');
      const [first] = emulator.mutationKeys;
      expect({
        partial: CoordinatorPartialWriteError.is(error) && {
          cause: String(error.cause),
          landed: [...error.landed].sort(),
        },
        // The created key and the first batch of replacements were written.
        written: written.length,
        mutations: emulator.mutationKeys.length,
      }).toEqual({
        partial: { cause: 'Error: connection reset', landed: [...written].sort() },
        written: 1 + first!,
        mutations: 2,
      });
    });

    it('throws the failure itself when a compare-and-set wrote no key', async () => {
      const { emulator, coordinator } = makeCoordinator();
      await coordinator.compareAndSwap([{ key: 'a', expectedHash: null, value: 'v0' }], null);
      emulator.onBeforeMutationWrite = () => {
        throw new Error('connection reset');
      };

      const error: unknown = await coordinator
        .compareAndSwap([{ key: 'a', expectedHash: sha256('v0'), value: 'v1' }], null)
        .catch((thrown: unknown) => thrown);

      expect({ partial: CoordinatorPartialWriteError.is(error), message: String(error) }).toEqual({
        partial: false,
        message: 'Error: connection reset',
      });
    });

    it('releases the tenures a lease call started before a later batch fails', async () => {
      vi.useFakeTimers();
      try {
        const { emulator, coordinator } = makeCoordinator();
        const [fresh, ...expired] = keys;
        await coordinator.leaseMany(expired, 'old', { ttlMs: 1000, signal: null });
        vi.setSystemTime(Date.now() + 2000);
        failSecondMutation(emulator);

        await expect(
          coordinator.leaseMany([fresh!, ...expired], 'me', { ttlMs: 60_000, signal: null }),
        ).rejects.toThrow('connection reset');

        emulator.onBeforeMutationWrite = null;
        const holders = keys.map(
          (key) => (JSON.parse(emulator.rows.get(`l:${key}`)!) as { holder: string | null }).holder,
        );
        expect({
          released: holders.filter((holder) => holder === null).length,
          untouched: holders.filter((holder) => holder === 'old').length,
          held: holders.filter((holder) => holder === 'me').length,
        }).toEqual({
          // The call started the created tenure and the first batch of takeovers.
          released: 1 + emulator.mutationKeys[0]!,
          untouched: expired.length - emulator.mutationKeys[0]!,
          held: 0,
        });
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('costs a fixed few statements for a whole batch', async () => {
    vi.useFakeTimers();
    try {
      const { emulator, coordinator } = makeCoordinator();
      const keys = Array.from({ length: 32 }, (unused, index) => `run-${index}`);

      // Fresh keys: one read, one strict insert.
      await coordinator.leaseMany(keys, 'me', { ttlMs: 1000, signal: null });
      expect(emulator.statements).toBe(2);

      // Renewals: one read, one multi-row CAS, one read-after.
      emulator.statements = 0;
      await coordinator.leaseMany(keys, 'me', { ttlMs: 1000, signal: null });
      expect(emulator.statements).toBe(3);

      // Releases: the same three.
      emulator.statements = 0;
      await coordinator.releaseMany(keys, 'me', null);
      expect(emulator.statements).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
