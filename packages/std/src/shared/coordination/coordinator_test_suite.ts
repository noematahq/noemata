import { describe, expect, it, type TestContext } from 'vitest';
import type { Coordinator, LeaseOutcome } from './coordinator.ts';

interface CoordinatorHarness {
  coordinator: Coordinator;
  /**
   * Move time forward by `ms` — a fake clock for the local backend, a real
   * wait for a live one. The suite keeps its TTLs at or below one second so a
   * real wait stays tolerable.
   */
  advance: (ms: number) => void | Promise<void>;
  dispose?: () => Promise<void>;
}

export interface CoordinatorContractOptions {
  /**
   * Build a fresh, isolated coordinator for one test. May call `ctx.skip()`
   * when the backend is unavailable. `dispose` is awaited after the test.
   */
  create: (ctx: TestContext) => Promise<CoordinatorHarness>;
}

const TTL = 1000;

function heldSeq(outcome: LeaseOutcome): number {
  if (!('held' in outcome)) {
    throw new Error(`Expected a held lease, got ${JSON.stringify(outcome)}`);
  }
  return outcome.held.seq;
}

/**
 * Backend-agnostic contract for {@link Coordinator}. Run against the local
 * reference and every distributed backend so their semantics cannot drift.
 * True cross-process races need real parallelism and belong in each backend's
 * own integration suite.
 */
export function runCoordinatorContractTests(options: CoordinatorContractOptions): void {
  async function withCoordinator(
    ctx: TestContext,
    body: (harness: CoordinatorHarness) => Promise<void>,
  ): Promise<void> {
    const harness = await options.create(ctx);
    try {
      await body(harness);
    } finally {
      await harness.dispose?.();
    }
  }

  describe('Coordinator contract', () => {
    it('restores fencing floors for fresh keys and live holders without stealing other leases', (ctx) =>
      withCoordinator(ctx, async ({ coordinator }) => {
        await coordinator.lease('renew', 'me', { ttlMs: TTL, signal: null });
        await coordinator.lease('other', 'rival', { ttlMs: TTL, signal: null });
        const outcomes = await coordinator.leaseMany(['fresh', 'renew', 'other'], 'me', {
          ttlMs: TTL,
          signal: null,
          minimumSeq: new Map([
            ['fresh', 50],
            ['renew', 70],
            ['other', 90],
          ]),
        });
        expect(Object.fromEntries(outcomes)).toEqual({
          fresh: { held: { seq: 50 } },
          renew: { held: { seq: 70 } },
          other: { lost: { holder: 'rival' } },
        });
        expect(
          await coordinator.lease('renew', 'me', {
            ttlMs: TTL,
            signal: null,
            minimumSeq: new Map([['renew', 2]]),
          }),
        ).toEqual({ held: { seq: 70 } });
        await coordinator.release('fresh', 'me', null);
        expect(await coordinator.lease('fresh', 'next', { ttlMs: TTL, signal: null })).toEqual({
          held: { seq: 51 },
        });
      }));

    it('rejects invalid fencing floors before leasing any key', (ctx) =>
      withCoordinator(ctx, async ({ coordinator }) => {
        for (const floor of [0, -1, 1.5, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
          await expect(
            coordinator.lease('invalid', 'me', {
              ttlMs: TTL,
              signal: null,
              minimumSeq: new Map([['invalid', floor]]),
            }),
          ).rejects.toThrow(RangeError);
        }
        expect(await coordinator.lease('invalid', 'next', { ttlMs: TTL, signal: null })).toEqual({
          held: { seq: 1 },
        });
      }));

    it('a fresh key is won, and read returns its value', (ctx) =>
      withCoordinator(ctx, async ({ coordinator }) => {
        expect(await coordinator.claim('occ', 'run-1', { ttlMs: TTL, signal: null })).toEqual({
          won: {},
        });
        expect(await coordinator.read(['occ', 'missing'], null)).toEqual(
          new Map([['occ', 'run-1']]),
        );
      }));

    it('a second claim loses and reports the winning value', (ctx) =>
      withCoordinator(ctx, async ({ coordinator }) => {
        await coordinator.claim('occ', 'run-1', { ttlMs: TTL, signal: null });
        expect(await coordinator.claim('occ', 'run-2', { ttlMs: TTL, signal: null })).toEqual({
          lost: { current: 'run-1' },
        });
      }));

    it('exactly one of many concurrent claimants wins', (ctx) =>
      withCoordinator(ctx, async ({ coordinator }) => {
        const outcomes = await Promise.all(
          Array.from({ length: 8 }, (unused, i) =>
            coordinator.claim('occ', `run-${i}`, { ttlMs: TTL, signal: null }),
          ),
        );
        const winners = outcomes.filter((outcome) => 'won' in outcome);
        expect(winners).toHaveLength(1);
        const winnerValue = `run-${outcomes.findIndex((outcome) => 'won' in outcome)}`;
        for (const outcome of outcomes) {
          if ('lost' in outcome) {
            expect(outcome.lost.current).toBe(winnerValue);
          }
        }
      }));

    it('claims many keys at once, judging each on its own', (ctx) =>
      withCoordinator(ctx, async ({ coordinator }) => {
        await coordinator.claim('taken', 'incumbent', { ttlMs: TTL, signal: null });
        const outcomes = await coordinator.claimMany(
          [
            { key: 'fresh-a', value: 'run-a' },
            { key: 'taken', value: 'run-b' },
            { key: 'fresh-b', value: 'run-c' },
          ],
          { ttlMs: TTL, signal: null },
        );
        expect(Object.fromEntries(outcomes)).toEqual({
          'fresh-a': { won: {} },
          taken: { lost: { current: 'incumbent' } },
          'fresh-b': { won: {} },
        });
        // One contended key never costs the others their claim.
        expect(await coordinator.read(['fresh-a', 'fresh-b', 'taken'], null)).toEqual(
          new Map([
            ['fresh-a', 'run-a'],
            ['fresh-b', 'run-c'],
            ['taken', 'incumbent'],
          ]),
        );
      }));

    it('claims a key repeated within one batch once, under the first value', (ctx) =>
      withCoordinator(ctx, async ({ coordinator }) => {
        const outcomes = await coordinator.claimMany(
          [
            { key: 'occ', value: 'first' },
            { key: 'occ', value: 'second' },
          ],
          { ttlMs: TTL, signal: null },
        );
        // One slot per key, so one answer per key.
        expect(Object.fromEntries(outcomes)).toEqual({ occ: { won: {} } });
        expect(await coordinator.read(['occ'], null)).toEqual(new Map([['occ', 'first']]));
      }));

    it('claims an expired key inside a batch alongside fresh ones', (ctx) =>
      withCoordinator(ctx, async ({ coordinator, advance }) => {
        await coordinator.claim('stale', 'old', { ttlMs: TTL, signal: null });
        await advance(TTL + 100);
        const outcomes = await coordinator.claimMany(
          [
            { key: 'stale', value: 'new' },
            { key: 'other', value: 'also-new' },
          ],
          { ttlMs: TTL, signal: null },
        );
        expect(Object.fromEntries(outcomes)).toEqual({
          stale: { won: {} },
          other: { won: {} },
        });
        expect(await coordinator.read(['stale'], null)).toEqual(new Map([['stale', 'new']]));
      }));

    it('unclaims many at once, sparing keys another value now holds', (ctx) =>
      withCoordinator(ctx, async ({ coordinator }) => {
        await coordinator.claimMany(
          [
            { key: 'mine-a', value: 'v' },
            { key: 'mine-b', value: 'v' },
            { key: 'theirs', value: 'someone-else' },
          ],
          { ttlMs: TTL, signal: null },
        );
        await coordinator.unclaimMany(
          [
            { key: 'mine-a', value: 'v' },
            { key: 'mine-b', value: 'v' },
            { key: 'theirs', value: 'v' },
            { key: 'never-claimed', value: 'v' },
          ],
          null,
        );
        expect(await coordinator.read(['mine-a', 'mine-b', 'theirs'], null)).toEqual(
          new Map([['theirs', 'someone-else']]),
        );
      }));

    it('an empty batch is a no-op', (ctx) =>
      withCoordinator(ctx, async ({ coordinator }) => {
        expect(await coordinator.claimMany([], { ttlMs: TTL, signal: null })).toEqual(new Map());
        await coordinator.unclaimMany([], null);
        expect(await coordinator.leaseMany([], 'alpha', { ttlMs: TTL, signal: null })).toEqual(
          new Map(),
        );
        await coordinator.releaseMany([], 'alpha', null);
      }));

    it('an expired claim is claimable again', (ctx) =>
      withCoordinator(ctx, async ({ coordinator, advance }) => {
        await coordinator.claim('occ', 'run-1', { ttlMs: TTL, signal: null });
        await advance(TTL + 100);
        expect(await coordinator.claim('occ', 'run-2', { ttlMs: TTL, signal: null })).toEqual({
          won: {},
        });
        expect(await coordinator.read(['occ'], null)).toEqual(new Map([['occ', 'run-2']]));
      }));

    it('claims and leases reject a non-positive TTL; sweep rejects a negative retention', (ctx) =>
      withCoordinator(ctx, async ({ coordinator }) => {
        await expect(coordinator.claim('occ', 'v', { ttlMs: 0, signal: null })).rejects.toThrow(
          RangeError,
        );
        await expect(
          coordinator.lease('run', 'alpha', { ttlMs: -1, signal: null }),
        ).rejects.toThrow(RangeError);
        await expect(coordinator.sweep(-1, null)).rejects.toThrow(RangeError);
        await expect(coordinator.sweep(Number.NaN, null)).rejects.toThrow(RangeError);
      }));

    it('refuses every operation under an already-aborted lifetime', (ctx) =>
      withCoordinator(ctx, async ({ coordinator }) => {
        const signal = AbortSignal.abort();
        await expect(coordinator.claim('occ', 'v', { ttlMs: TTL, signal })).rejects.toThrow();
        await expect(coordinator.lease('run', 'alpha', { ttlMs: TTL, signal })).rejects.toThrow();
        await expect(coordinator.unclaim('occ', 'v', signal)).rejects.toThrow();
        await expect(coordinator.release('run', 'alpha', signal)).rejects.toThrow();
        await expect(
          coordinator.leaseMany(['run'], 'alpha', { ttlMs: TTL, signal }),
        ).rejects.toThrow();
        await expect(coordinator.releaseMany(['run'], 'alpha', signal)).rejects.toThrow();
        await expect(coordinator.read(['occ'], signal)).rejects.toThrow();
        await expect(coordinator.sweep(0, signal)).rejects.toThrow();
      }));

    it('unclaim drops the claim only while it still holds the value', (ctx) =>
      withCoordinator(ctx, async ({ coordinator }) => {
        await coordinator.claim('occ', 'run-1', { ttlMs: TTL, signal: null });
        await coordinator.unclaim('occ', 'someone-else', null);
        expect(await coordinator.claim('occ', 'run-2', { ttlMs: TTL, signal: null })).toEqual({
          lost: { current: 'run-1' },
        });
        await coordinator.unclaim('occ', 'run-1', null);
        expect(await coordinator.claim('occ', 'run-2', { ttlMs: TTL, signal: null })).toEqual({
          won: {},
        });
        // Unclaiming an absent key is a no-op.
        await coordinator.unclaim('missing', 'x', null);
      }));

    it('a lease is acquired, renewed under the same token, and defended', (ctx) =>
      withCoordinator(ctx, async ({ coordinator }) => {
        const acquired = await coordinator.lease('run', 'alpha', { ttlMs: TTL, signal: null });
        const seq = heldSeq(acquired);
        expect(await coordinator.lease('run', 'alpha', { ttlMs: TTL, signal: null })).toEqual({
          held: { seq },
        });
        expect(await coordinator.lease('run', 'beta', { ttlMs: TTL, signal: null })).toEqual({
          lost: { holder: 'alpha' },
        });
      }));

    it('renewal extends the tenure beyond the original expiry', (ctx) =>
      withCoordinator(ctx, async ({ coordinator, advance }) => {
        await coordinator.lease('run', 'alpha', { ttlMs: TTL, signal: null });
        await advance(TTL * 0.6);
        await coordinator.lease('run', 'alpha', { ttlMs: TTL, signal: null });
        await advance(TTL * 0.6);
        // 1.2 × TTL after the acquire — past the original expiry, inside the renewed one.
        expect(await coordinator.lease('run', 'beta', { ttlMs: TTL, signal: null })).toEqual({
          lost: { holder: 'alpha' },
        });
      }));

    it('takeover after expiry starts a new tenure under a higher fencing token', (ctx) =>
      withCoordinator(ctx, async ({ coordinator, advance }) => {
        const seq = heldSeq(await coordinator.lease('run', 'alpha', { ttlMs: TTL, signal: null }));
        await advance(TTL + 100);
        expect(
          heldSeq(await coordinator.lease('run', 'beta', { ttlMs: TTL, signal: null })),
        ).toBeGreaterThan(seq);
      }));

    it('an expired holder re-acquires under a higher fencing token', (ctx) =>
      withCoordinator(ctx, async ({ coordinator, advance }) => {
        const seq = heldSeq(await coordinator.lease('run', 'alpha', { ttlMs: TTL, signal: null }));
        await advance(TTL + 100);
        expect(
          heldSeq(await coordinator.lease('run', 'alpha', { ttlMs: TTL, signal: null })),
        ).toBeGreaterThan(seq);
      }));

    it('release frees the lease and the next tenure continues the sequence', (ctx) =>
      withCoordinator(ctx, async ({ coordinator }) => {
        const seq = heldSeq(await coordinator.lease('run', 'alpha', { ttlMs: TTL, signal: null }));
        await coordinator.release('run', 'alpha', null);
        expect(
          heldSeq(await coordinator.lease('run', 'beta', { ttlMs: TTL, signal: null })),
        ).toBeGreaterThan(seq);
      }));

    it('leases many keys at once, judging each on its own', (ctx) =>
      withCoordinator(ctx, async ({ coordinator, advance }) => {
        await coordinator.lease('theirs', 'beta', { ttlMs: TTL, signal: null });
        const mine = heldSeq(
          await coordinator.lease('mine', 'alpha', { ttlMs: TTL, signal: null }),
        );
        const stale = heldSeq(
          await coordinator.lease('stale', 'gamma', { ttlMs: 200, signal: null }),
        );
        await advance(300);
        const outcomes = await coordinator.leaseMany(
          ['fresh', 'mine', 'theirs', 'stale', 'fresh'],
          'alpha',
          { ttlMs: TTL, signal: null },
        );
        // A fresh key starts a tenure, an own live one renews under the same
        // token, another holder's live one is lost, an expired one is taken
        // over under a higher token — and a repeated key answers once.
        expect(Object.fromEntries(outcomes)).toEqual({
          fresh: { held: { seq: 1 } },
          mine: { held: { seq: mine } },
          theirs: { lost: { holder: 'beta' } },
          stale: { held: { seq: stale + 1 } },
        });
        // Every tenure granted is live: a rival loses each of them.
        expect(
          Object.fromEntries(
            await coordinator.leaseMany(['fresh', 'mine', 'stale'], 'delta', {
              ttlMs: TTL,
              signal: null,
            }),
          ),
        ).toEqual({
          fresh: { lost: { holder: 'alpha' } },
          mine: { lost: { holder: 'alpha' } },
          stale: { lost: { holder: 'alpha' } },
        });
      }));

    it('releases many keys at once, sparing those another holder has', (ctx) =>
      withCoordinator(ctx, async ({ coordinator }) => {
        const a = heldSeq(await coordinator.lease('a', 'alpha', { ttlMs: TTL, signal: null }));
        const b = heldSeq(await coordinator.lease('b', 'alpha', { ttlMs: TTL, signal: null }));
        await coordinator.lease('c', 'beta', { ttlMs: TTL, signal: null });
        await coordinator.releaseMany(['a', 'b', 'c', 'never-leased'], 'alpha', null);
        // The released keys continue their sequences under the next holder;
        // the key another holder has is untouched.
        expect(
          Object.fromEntries(
            await coordinator.leaseMany(['a', 'b', 'c'], 'gamma', { ttlMs: TTL, signal: null }),
          ),
        ).toEqual({
          a: { held: { seq: a + 1 } },
          b: { held: { seq: b + 1 } },
          c: { lost: { holder: 'beta' } },
        });
      }));

    it('release by a non-holder changes nothing', (ctx) =>
      withCoordinator(ctx, async ({ coordinator }) => {
        await coordinator.lease('run', 'alpha', { ttlMs: TTL, signal: null });
        await coordinator.release('run', 'beta', null);
        expect(await coordinator.lease('run', 'gamma', { ttlMs: TTL, signal: null })).toEqual({
          lost: { holder: 'alpha' },
        });
      }));

    it('read never answers for lease keys', (ctx) =>
      withCoordinator(ctx, async ({ coordinator }) => {
        await coordinator.lease('run', 'alpha', { ttlMs: TTL, signal: null });
        expect(await coordinator.read(['run'], null)).toEqual(new Map());
      }));

    it('sweep drops entries expired past the retention and spares the rest', (ctx) =>
      withCoordinator(ctx, async ({ coordinator, advance }) => {
        const shortTtl = 200;
        await coordinator.claim('old', 'a', { ttlMs: shortTtl, signal: null });
        await coordinator.lease('run', 'alpha', { ttlMs: shortTtl, signal: null });
        await advance(shortTtl + 100);
        await coordinator.claim('fresh', 'b', { ttlMs: TTL * 10, signal: null });
        expect(await coordinator.sweep(0, null)).toBe(2);
        expect(await coordinator.sweep(0, null)).toBe(0);
        expect(await coordinator.read(['fresh'], null)).toEqual(new Map([['fresh', 'b']]));
        // The swept key is claimable and the swept lease restarts its
        // sequence — the retention horizon, not the sweep, is what protects a
        // seq still worth fencing.
        expect(await coordinator.claim('old', 'c', { ttlMs: TTL, signal: null })).toEqual({
          won: {},
        });
        expect(heldSeq(await coordinator.lease('run', 'beta', { ttlMs: TTL, signal: null }))).toBe(
          1,
        );
      }));

    it('sweep with a retention spares recently expired entries', (ctx) =>
      withCoordinator(ctx, async ({ coordinator, advance }) => {
        await coordinator.claim('occ', 'a', { ttlMs: 200, signal: null });
        await advance(300);
        expect(await coordinator.sweep(60 * 60 * 1000, null)).toBe(0);
      }));
  });

  describe('values', () => {
    // SHA-256 of the UTF-8 text, lowercase hex: the digest `expectedHash` names.
    const HASH = {
      one: '7692c3ad3540bb803c020b3aee66cd8887123234ea0c6e7143c0add73ff431ed',
      'zwei — ü': '309833f9ebc8a3cb5e3a5e3c321eb4c5f367a3ff47600b2be8cd532c1e14ced4',
    };

    it('creates absent keys, replaces on a matching hash, and leaves out writes that lost', (ctx) =>
      withCoordinator(ctx, async ({ coordinator }) => {
        const key = 'dir/state.json';
        expect(
          await coordinator.compareAndSwap([{ key, expectedHash: null, value: 'one' }], null),
        ).toEqual(new Set([key]));
        expect(
          await coordinator.compareAndSwap([{ key, expectedHash: null, value: 'again' }], null),
        ).toEqual(new Set());
        expect(
          await coordinator.compareAndSwap(
            [
              { key, expectedHash: HASH.one, value: 'two' },
              { key: 'dir/other.json', expectedHash: null, value: 'first' },
            ],
            null,
          ),
        ).toEqual(new Set([key, 'dir/other.json']));
        expect(
          await coordinator.compareAndSwap([{ key, expectedHash: HASH.one, value: 'stale' }], null),
        ).toEqual(new Set());
        expect(
          await coordinator.readValues([key, 'dir/other.json', 'dir/missing.json'], null),
        ).toEqual(
          new Map([
            [key, 'two'],
            ['dir/other.json', 'first'],
          ]),
        );
      }));

    it('hashes a non-ASCII value as its UTF-8 bytes', (ctx) =>
      withCoordinator(ctx, async ({ coordinator }) => {
        const key = 'utf8.json';
        await coordinator.compareAndSwap([{ key, expectedHash: null, value: 'zwei — ü' }], null);
        expect(
          await coordinator.compareAndSwap(
            [{ key, expectedHash: HASH['zwei — ü'], value: 'drei' }],
            null,
          ),
        ).toEqual(new Set([key]));
      }));

    it('lets one of several concurrent writers from the same value win', (ctx) =>
      withCoordinator(ctx, async ({ coordinator }) => {
        const key = 'race.json';
        await coordinator.compareAndSwap([{ key, expectedHash: null, value: 'one' }], null);
        const landed = await Promise.all(
          ['a', 'b', 'c'].map((value) =>
            coordinator.compareAndSwap([{ key, expectedHash: HASH.one, value }], null),
          ),
        );
        expect(landed.map((keys) => keys.size).sort()).toEqual([0, 0, 1]);
      }));

    it('lists values under a prefix and keeps them through a sweep', (ctx) =>
      withCoordinator(ctx, async ({ coordinator }) => {
        await coordinator.compareAndSwap(
          [
            { key: 'a/one.json', expectedHash: null, value: '1' },
            { key: 'a/two.json', expectedHash: null, value: '2' },
            { key: 'b/three.json', expectedHash: null, value: '3' },
          ],
          null,
        );
        await coordinator.sweep(0, null);
        expect(await coordinator.listValues('a/', null)).toEqual(
          new Map([
            ['a/one.json', '1'],
            ['a/two.json', '2'],
          ]),
        );
        expect((await coordinator.listValues('', null)).size).toBe(3);
        expect(await coordinator.read(['a/one.json'], null)).toEqual(new Map());
      }));
  });
}
