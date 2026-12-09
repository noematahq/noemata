import { createHash } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CoordinationNotInitializedError } from '@noemata/std/coordination/coordination_errors.ts';
import type { ClickHouseClientLike } from '../../shared/db/clickhouse_client_like.ts';
import { isAccessDeniedError } from '../../shared/clickhouse_errors.ts';
import { probeKeeperMap } from '../../shared/testing/keeper_map_probe.ts';
import { createTestClient, TEST_CLICKHOUSE_URL } from '../../shared/testing/test_client.ts';
import { uniqueTestPrefix } from '../../shared/testing/unique_test_prefix.ts';
import { ClickHouseChannel } from './channel.ts';

let client: ClickHouseClientLike;
/** The lifetime of the suite; nothing aborts it. */
const lifetime = new AbortController();
const operator = { username: 'default', password: '' };

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

beforeAll(() => {
  client = createTestClient();
});

afterAll(async () => {
  await client.close();
});

it('creates the coordination database and table of a Keeper channel only through ensureCoordinationSchema', async (ctx) => {
  const prefix = uniqueTestPrefix('channel_coordination');
  if (!(await probeKeeperMap(client, prefix))) {
    ctx.skip();
    return;
  }
  const database = `${prefix}_db`;
  const channel = new ClickHouseChannel({
    hosts: TEST_CLICKHOUSE_URL,
    coordination: { clickhouse_keeper: { database } },
  });
  try {
    const connection = channel.as({ auth: operator, database: 'default' });
    const coordinator = connection.coordination!;
    await expect(coordinator.readValues(['head.json'], lifetime.signal)).rejects.toSatisfy(
      CoordinationNotInitializedError.is,
    );
    await connection.ensureCoordinationSchema(lifetime.signal);
    await coordinator.compareAndSwap(
      [{ key: 'head.json', expectedHash: null, value: 'r1' }],
      lifetime.signal,
    );
    expect([...(await coordinator.readValues(['head.json'], lifetime.signal))]).toEqual([
      ['head.json', 'r1'],
    ]);
  } finally {
    await channel.close();
    await client.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` });
  }
});

it('reads and writes the coordination table with the grants of each connection’s account', async (ctx) => {
  const prefix = uniqueTestPrefix('channel_coordination_grants');
  if (!(await probeKeeperMap(client, prefix))) {
    ctx.skip();
    return;
  }
  const database = `${prefix}_db`;
  const table = `${database}.noemata_coordination`;
  const reader = { username: `${prefix}_reader`, password: 'reader' };
  const channel = new ClickHouseChannel({
    hosts: TEST_CLICKHOUSE_URL,
    coordination: { clickhouse_keeper: { database } },
  });
  const owner = channel.as({ auth: operator, database: 'default' });
  const outcome = (run: Promise<unknown>) =>
    run.then(
      () => 'allowed',
      (error: unknown) => (isAccessDeniedError(error) ? 'denied' : Promise.reject(error)),
    );
  /**
   * Runs each coordinator operation as the reader. The operator creates the
   * value that `replace` swaps and the claim that `unclaim` removes, so each
   * outcome depends on one statement kind only.
   */
  const attempt = async (step: string) => {
    const coordinator = channel.as({ auth: reader, database: 'default' }).coordination!;
    const swapped = `swapped_${step}.json`;
    const claimed = `claimed_${step}`;
    await owner.coordination!.compareAndSwap(
      [{ key: swapped, expectedHash: null, value: 'before' }],
      lifetime.signal,
    );
    await owner.coordination!.claim(claimed, 'holder', { ttlMs: 60_000, signal: lifetime.signal });
    return {
      read: await outcome(coordinator.readValues(['head.json'], lifetime.signal)),
      create: await outcome(
        coordinator.compareAndSwap(
          [{ key: `created_${step}.json`, expectedHash: null, value: 'created' }],
          lifetime.signal,
        ),
      ),
      replace: await outcome(
        coordinator.compareAndSwap(
          [{ key: swapped, expectedHash: sha256('before'), value: 'after' }],
          lifetime.signal,
        ),
      ),
      unclaim: await outcome(coordinator.unclaim(claimed, 'holder', lifetime.signal)),
    };
  };
  try {
    await owner.ensureCoordinationSchema(lifetime.signal);
    await owner.coordination!.compareAndSwap(
      [{ key: 'head.json', expectedHash: null, value: 'r1' }],
      lifetime.signal,
    );
    await client.command({
      query: `CREATE USER ${reader.username} IDENTIFIED BY '${reader.password}'`,
    });

    const outcomes: Record<string, Awaited<ReturnType<typeof attempt>>> = {
      none: await attempt('none'),
    };
    for (const grant of ['SELECT', 'INSERT', 'ALTER UPDATE', 'ALTER DELETE']) {
      await client.command({ query: `GRANT ${grant} ON ${table} TO ${reader.username}` });
      outcomes[grant] = await attempt(grant.toLowerCase().replace(' ', '_'));
    }

    expect(outcomes).toEqual({
      none: { read: 'denied', create: 'denied', replace: 'denied', unclaim: 'denied' },
      SELECT: { read: 'allowed', create: 'denied', replace: 'denied', unclaim: 'denied' },
      INSERT: { read: 'allowed', create: 'allowed', replace: 'denied', unclaim: 'denied' },
      'ALTER UPDATE': { read: 'allowed', create: 'allowed', replace: 'allowed', unclaim: 'denied' },
      'ALTER DELETE': {
        read: 'allowed',
        create: 'allowed',
        replace: 'allowed',
        unclaim: 'allowed',
      },
    });
  } finally {
    await channel.close();
    await client.command({ query: `DROP USER IF EXISTS ${reader.username}` });
    await client.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` });
  }
});
