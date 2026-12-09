import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CoordinationNotInitializedError } from '@noemata/std/coordination/coordination_errors.ts';
import { runCoordinatorContractTests } from '@noemata/std/coordination/coordinator_test_suite.ts';
import type { ClickHouseClientLike } from '../../shared/db/clickhouse_client_like.ts';
import { isKeeperNodeExistsError } from '../../shared/clickhouse_errors.ts';
import { probeKeeperMap } from '../../shared/testing/keeper_map_probe.ts';
import { createTestClient } from '../../shared/testing/test_client.ts';
import { uniqueTestPrefix } from '../../shared/testing/unique_test_prefix.ts';
import { KeeperMapCoordinator } from './keeper_map_coordinator.ts';
import {
  WIDE_COORDINATOR_CALLS,
  runWideCoordinatorCalls,
} from './testing/wide_coordinator_calls.ts';

let client: ClickHouseClientLike;
/** The lifetime of the suite; nothing aborts it. */
const lifetime = new AbortController();

beforeAll(() => {
  client = createTestClient();
});

afterAll(async () => {
  await client.close();
});

/**
 * The contract against a real KeeperMap. Skips wherever the backend has no
 * Keeper configured — the chDB engine the default harness runs on doesn't;
 * under `NOEMATA_CH_ENGINE=docker` the test container runs embedded Keeper
 * (dev-cli/keeper.xml) and the suite executes for real. `advance` is a real
 * wait; the suite keeps its TTLs at or below a second for exactly this
 * backend.
 */
describe('KeeperMapCoordinator (live KeeperMap)', () => {
  runCoordinatorContractTests({
    create: async (ctx) => {
      const prefix = uniqueTestPrefix('kmc_test');
      if (!(await probeKeeperMap(client, prefix))) {
        ctx.skip();
      }
      const coordinator = new KeeperMapCoordinator({ client, prefix, database: 'default' });
      await coordinator.ensureSchema(lifetime.signal);
      return {
        coordinator,
        advance: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        dispose: async () => {
          await client
            .command({ query: `DROP TABLE IF EXISTS default.${prefix}_coordination SYNC` })
            .catch(() => {});
        },
      };
    },
  });
});

describe('KeeperMapCoordinator schema', () => {
  it('refuses statements against a missing table or database until ensureSchema creates them', async (ctx) => {
    const prefix = uniqueTestPrefix('kmc_schema');
    if (!(await probeKeeperMap(client, prefix))) {
      ctx.skip();
      return;
    }
    const database = `${prefix}_db`;
    const inDefault = new KeeperMapCoordinator({ client, prefix, database: 'default' });
    const inMissingDatabase = new KeeperMapCoordinator({ client, prefix, database });
    try {
      for (const coordinator of [inDefault, inMissingDatabase]) {
        await expect(coordinator.readValues(['head.json'], lifetime.signal)).rejects.toSatisfy(
          CoordinationNotInitializedError.is,
        );
        await coordinator.ensureSchema(lifetime.signal);
        await coordinator.ensureSchema(lifetime.signal);
        expect(
          await coordinator.compareAndSwap(
            [{ key: 'head.json', expectedHash: null, value: 'r1' }],
            lifetime.signal,
          ),
        ).toEqual(new Set(['head.json']));
      }
    } finally {
      await client.command({ query: `DROP TABLE IF EXISTS default.${prefix}_coordination SYNC` });
      await client.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` });
    }
  });
});

describe('KeeperMapCoordinator wide calls (live KeeperMap)', () => {
  it('reads, replaces, claims, and unclaims more keys than one array parameter holds', async (ctx) => {
    const prefix = uniqueTestPrefix('kmc_wide');
    if (!(await probeKeeperMap(client, prefix))) {
      ctx.skip();
      return;
    }
    const coordinator = new KeeperMapCoordinator({ client, prefix, database: 'default' });
    await coordinator.ensureSchema(lifetime.signal);
    ctx.onTestFinished(async () => {
      await client.command({ query: `DROP TABLE IF EXISTS default.${prefix}_coordination SYNC` });
    });
    expect(await runWideCoordinatorCalls(coordinator, lifetime.signal)).toEqual(
      WIDE_COORDINATOR_CALLS,
    );
  });
});

/**
 * The coordinator classifies Keeper races by the server's human-readable
 * message (every KeeperMap failure arrives as KEEPER_EXCEPTION). Pin the text a
 * real Keeper produces, so a wording change in a ClickHouse upgrade fails here
 * rather than as a scheduler that never dispatches.
 */
describe('Keeper error classification (live KeeperMap)', () => {
  it('a strict-mode insert on an existing key is a node-exists error', async (ctx) => {
    const prefix = uniqueTestPrefix('kmc_err');
    if (!(await probeKeeperMap(client, prefix))) {
      ctx.skip();
      return;
    }
    const table = `default.${prefix}_coordination`;
    try {
      await client.command({
        query: `CREATE TABLE ${table} (key String, value String) ENGINE = KeeperMap('/${prefix}_coordination') PRIMARY KEY key`,
      });
      const insert = () =>
        client.insert({
          table,
          format: 'JSONEachRow',
          values: [{ key: 'k', value: 'v' }],
          clickhouse_settings: { async_insert: 0, keeper_map_strict_mode: 1 },
        });
      await insert();
      await expect(insert()).rejects.toSatisfy(isKeeperNodeExistsError);
    } finally {
      await client.command({ query: `DROP TABLE IF EXISTS ${table} SYNC` }).catch(() => {});
    }
  });
});
