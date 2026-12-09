import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ResourceTable } from '@noemata/frames/shared/db/resources/resolve_resource_table.ts';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { FileLayer } from '@noemata/cwd/file_layer';
import type { DeclaredResource } from '@noemata/db/resources/db_resource.ts';
import type { ResourceDeclarations } from '@noemata/frames/shared/store/frame_store.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import type { TableFixture } from '@noemata/frames/shared/testing/view_fixtures.ts';
import { resourceTableOf } from '@noemata/frames/shared/testing/resource_table.ts';
import { createTestClient } from '../../testing/test_client.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';
import { discoverClickHouseResources } from '../clickhouse_discover.ts';
import { rollupPhysicalName } from '../rollup/rollup_plan.ts';
import { parameterizedRelationOf } from '../../testing/clickhouse_view_fixtures.ts';
import { ClickHouseResourceInstaller, RETIRED_RETENTION_MS } from './resource_installer.ts';
import {
  ResourceDrainError,
  ResourceObjectConflictError,
  ResourceProbeError,
  ResourceStepError,
} from './resource_install_errors.ts';
import { resourceComment } from './resource_comment.ts';
import {
  acceleratorFields,
  ledgerAccelerators,
  ledgerRollups,
  type LedgerState,
  type TableLedger,
} from './resource_ledger.ts';
import {
  fileResourceLedger,
  resourceLedgerLayers,
  type ResourceLedgerStore,
} from './resource_ledger_store.ts';
import { clickhouseResourceSQL, type ResourceSQL } from './resource_sql.ts';
import { DRAIN_TIMEOUT_MS, type ResourceClock } from './run_resource_steps.ts';

/** Builds a resource table for a binding with no placeholder values. */
function resourceTable(binding: TableFixture): ResourceTable {
  return resourceTableOf(binding.table, parameterizedRelationOf('spans', binding));
}

const logger = new ServerLoggerProvider({ level: 'error' }).get();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The start of the current UTC day. The fixture rows sit in the three days before it. */
const TODAY = Math.floor(Date.now() / DAY) * DAY;
/** Planning time and latest fixture row before installation. */
const NOW = TODAY - DAY + 12 * HOUR + 20_000;
const OLDEST = TODAY - 3 * DAY + 9 * HOUR + 30 * MINUTE;
/** The start of the oldest day a backfill fills. */
const OLDEST_DAY = TODAY - 3 * DAY;
const FILE = '@frames/acceleration/spans.resources.json';

/** The part of the `by_service` rollup's physical names. */
const BY_SERVICE = rollupPhysicalName(FILE, 'by_service');
const SPANS = '@opentelemetry/views/traces#spans';
/** The frame of the fixture resources file. */
const HOST = '@opentelemetry/views/traces';

let client: ClickHouseClientLike;
let sql: ResourceSQL;
/** Temporary directory for fixture ledger files. */
let root: string;
/** The test connection's database, which the installer qualifies bare table names with. */
let current: string;
const lifetime = new AbortController();
const signal = lifetime.signal;

beforeAll(async () => {
  client = createTestClient();
  sql = clickhouseResourceSQL(client);
  root = await mkdtemp(join(tmpdir(), 'resource-ledger-'));
  [{ database: current }] = (await rows<{ database: string }>(
    'SELECT currentDatabase() AS database',
  )) as [{ database: string }];
});

afterAll(async () => {
  lifetime.abort();
  await client.close();
  await rm(root, { force: true, recursive: true });
});

async function rows<T>(query: string): Promise<T[]> {
  return sql.query<T>(query, {}, new AbortController().signal);
}

/** A clock at `nowMs` whose sleeps advance it, calling `onSleep` first. */
function clockAt(nowMs: number, onSleep: () => Promise<void> = async () => {}): ResourceClock {
  let now = nowMs;
  return {
    now: async () => now,
    sleep: async (ms) => {
      await onSleep();
      now += ms;
    },
  };
}

/**
 * Simulates an insert that remains active through the drain timeout and records `DROP TABLE` commands.
 */
function stuckInsert(tableDrops: string[]): (inner: ResourceSQL) => ResourceSQL {
  let serverMs = NOW;
  return (inner) => ({
    command: (statement, abort) => {
      if (statement.startsWith('DROP TABLE')) {
        tableDrops.push(statement);
      }
      return inner.command(statement, abort);
    },
    query: async <T>(
      statement: string,
      parameters: Record<string, unknown>,
      abort: AbortSignal,
    ) => {
      if (statement.includes('FROM system.processes')) {
        return [{ query_id: 'stuck-insert' }] as T[];
      }
      if (statement.includes('AS now_ms')) {
        serverMs += DRAIN_TIMEOUT_MS;
        return [{ now_ms: serverMs }] as T[];
      }
      return inner.query<T>(statement, parameters, abort);
    },
  });
}

/** Returns whether a resource step failed with a drain error. */
function drainFailure(error: unknown): boolean {
  return ResourceStepError.is(error) && ResourceDrainError.is(error.cause);
}

/** Inserts one span per `at`, alternating between two services, every third one an error. */
async function insertSpans(table: string, at: readonly number[]): Promise<void> {
  const values = at.map(
    (ms, i) =>
      `(fromUnixTimestamp64Milli(toInt64(${ms}), 'UTC'), '${i % 2 === 0 ? 'cart' : 'ads'}', '${i % 3 === 0 ? 'Error' : 'Ok'}')`,
  );
  await sql.command(
    `INSERT INTO ${table} (Timestamp, ServiceName, StatusCode) VALUES ${values.join(', ')}`,
    signal,
  );
}

function spansBetween(fromMs: number, toMs: number, stepMs: number): number[] {
  const at: number[] = [];
  for (let ms = fromMs; ms < toMs; ms += stepMs) {
    at.push(ms);
  }
  return at;
}

interface Fixture {
  source: string;
  /** `source` qualified with the connection's database. */
  qualified: string;
  deployment: string;
  declarations: ResourceDeclarations;
  installer(
    clock: ResourceClock,
    wrap?: (sql: ResourceSQL) => ResourceSQL,
  ): ClickHouseResourceInstaller;
  ledger: ResourceLedgerStore;
  /** The layers of the fixture's ledger files. */
  layers: readonly FileLayer[];
  ledgerStates(): Promise<{ state: LedgerState; covered_from_ms: number | null }[]>;
}

async function fixture(): Promise<Fixture> {
  const prefix = uniqueTestPrefix('resources');
  const source = `${prefix}_spans`;
  const deployment = `${prefix}_ns`;
  await sql.command(
    `CREATE TABLE ${source} (Timestamp DateTime64(9), ServiceName LowCardinality(String), StatusCode String)
     ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)`,
    signal,
  );
  const layers = resourceLedgerLayers(new HostWorkingDirectory({ cwd: join(root, prefix) }));
  const ledger = fileResourceLedger({ layers, database: current, signal });
  const binding: TableFixture = {
    table: source,
    timestamp: q.cached.syntax.expression('Timestamp'),
    scalars: new Map([
      ['Requests', { title: 'Requests', expression: 'count()' }],
      ['Errors', { title: 'Errors', expression: "countIf(StatusCode = 'Error')" }],
      // Status codes are strings and cannot be converted to UInt64.
      ['StatusSum', { title: 'Status sum', expression: 'sum(toUInt64(StatusCode))' }],
    ]),
  };
  const rollup: DeclaredResource = {
    name: `${FILE}#by_service`,
    table: SPANS,
    async: false,
    frameId: HOST,
    resource: {
      rollup: { grain: '1m', dimensions: ['ServiceName'], measures: ['Requests', 'Errors'] },
    },
  };
  return {
    source,
    qualified: `${current}.${source}`,
    deployment,
    declarations: {
      tables: new Map([[source, [rollup]]]),
      views: new Map([[SPANS, resourceTable(binding)]]),
      errors: new Map(),
      tableDeclarations: [],
    },
    installer: (clock, wrap = (inner) => inner) =>
      new ClickHouseResourceInstaller({
        sql: wrap(sql),
        ledger,
        deployment,
        database: current,
        logger,
        clock,
        onProgress: () => {},
      }),
    ledger,
    layers,
    ledgerStates: async () =>
      ledgerRollups((await ledger.read([source], signal))[0]!).map((entry) => ({
        state: entry.state,
        covered_from_ms: entry.covered?.fromMs ?? null,
      })),
  };
}

/** Returns the view cutover and verifies the ledger stores the same value. */
async function viewCutover(
  source: string,
  deployment: string,
  ledger: ResourceLedgerStore,
): Promise<number> {
  const [view] = await rows<{ create_table_query: string }>(
    `SELECT create_table_query FROM system.tables WHERE database = '${deployment}' AND name LIKE 'noemata_rollup%_mv'`,
  );
  const match = /fromUnixTimestamp64Milli\(toInt64\((\d+)\)/.exec(view!.create_table_query);
  const [entry] = ledgerRollups((await ledger.read([source], signal))[0]!);
  expect(entry!.cutoverMs).toBe(Number(match![1]));
  return Number(match![1]);
}

async function discover(
  source: string,
  deployment: string,
  ledger: ResourceLedgerStore,
  over: ResourceSQL = sql,
) {
  const [installed] = await discoverClickHouseResources({
    tables: [source],
    read: <T>(query: { sql: string; parameters?: Record<string, unknown> }) =>
      over.query<T>(query.sql, query.parameters ?? {}, signal),
    logger,
    deployment,
    ledger,
    signal,
  });
  return installed!;
}

describe('ClickHouseResourceInstaller', () => {
  it('backfills a coarser variant from a finer variant and the view table', async () => {
    const { source, deployment, declarations, installer, ledger } = await fixture();
    await insertSpans(source, spansBetween(OLDEST, NOW, 17 * MINUTE));
    const [fine] = declarations.tables.get(source)!;
    const variant = (grain: string, finer?: string): DeclaredResource => ({
      ...fine!,
      name: `${FILE}#by_service/${grain}`,
      resource: {
        rollup: {
          grain,
          dimensions: ['ServiceName'],
          measures: ['Requests', 'Errors'],
          ...(finer === undefined ? {} : { finer }),
        },
      },
    });
    const install = async (declared: DeclaredResource[], nowMs: number) => {
      const run = installer(clockAt(nowMs));
      const plan = await run.plan(
        { ...declarations, tables: new Map([[source, declared]]) },
        signal,
      );
      await run.install(plan, signal);
      await run.activate(plan, signal);
    };
    await install([variant('1m')], NOW);
    // Read rows older than the finer variant's range from the view table.
    const [finer] = ledgerRollups((await ledger.read([source], signal))[0]!);
    const older = spansBetween(
      finer!.covered!.fromMs - 2 * DAY,
      finer!.covered!.fromMs,
      29 * MINUTE,
    );
    await insertSpans(source, older);
    // The finer variant supplies rows in its covered range, including rows deleted from the view table.
    const held = `Timestamp >= fromUnixTimestamp64Milli(toInt64(${finer!.covered!.fromMs}), 'UTC')`;
    const [deleted] = await rows<{ n: string | number }>(
      `SELECT toUInt64(count()) AS n FROM ${source} WHERE ${held}`,
    );
    await sql.command(
      `ALTER TABLE ${source} DELETE WHERE ${held} SETTINGS mutations_sync = 2`,
      signal,
    );
    await install([variant('1m'), variant('1h', `${FILE}#by_service/1m`)], NOW + HOUR);

    const coarse = ledgerRollups((await ledger.read([source], signal))[0]!).find(
      (entry) => entry.shape.grainMs === HOUR,
    )!;
    const [stored] = await rows<{ requests: string | number }>(
      `SELECT toUInt64(sum(Requests__0)) AS requests FROM ${coarse.name}`,
    );
    const [raw] = await rows<{ requests: string | number }>(
      `SELECT toUInt64(count()) AS requests FROM ${source}`,
    );
    expect({
      state: coarse.state,
      coveredFrom: coarse.covered!.fromMs <= older[0]!,
      named: coarse.name.startsWith(`${deployment}.noemata_rollup_`),
      requests: Number(stored!.requests),
    }).toEqual({
      state: 'ready',
      coveredFrom: true,
      named: true,
      requests: Number(raw!.requests) + Number(deleted!.n),
    });
    expect(Number(deleted!.n)).toBeGreaterThan(0);
  });

  it('installs a rollup, reports it ready with its covered range, and retires and prunes it', async () => {
    const { source, qualified, deployment, declarations, installer, ledgerStates, ledger } =
      await fixture();
    await insertSpans(source, spansBetween(OLDEST, NOW, 17 * MINUTE));

    // The ledger remains `backfilling` during the wait.
    const observed: unknown[] = [];
    const clock = clockAt(NOW, async () => {
      observed.push(...(await ledgerStates()));
      // Insert rows while the backfill waits; the view should write them.
      const live = Date.now();
      await insertSpans(source, spansBetween(live + HOUR, live + 2 * HOUR, 7 * MINUTE));
    });
    const first = installer(clock);
    const plan = await first.plan(declarations, signal);
    await first.assertGrants(plan, signal);
    const createdAfter = Date.now();
    await first.install(plan, signal);
    await first.activate(plan, signal);
    // The ledger and view use one cutover at least 30 seconds after creation.
    const cutoverMs = await viewCutover(source, deployment, ledger);
    expect(cutoverMs).toBeGreaterThanOrEqual(createdAfter + 30_000);
    expect(cutoverMs).toBeLessThan(Date.now() + 31_000);
    expect(observed).toEqual([{ state: 'backfilling', covered_from_ms: cutoverMs }]);
    expect(await ledgerStates()).toEqual([{ state: 'ready', covered_from_ms: OLDEST_DAY }]);

    const [rollup] = (await discover(source, deployment, ledger)).rollups;
    const [target] = [...plan.objects];
    const sql = (node: QueryExpressionNode) => clickhouseDialect.render(node).sql;
    const { definition } = rollup!;
    expect({
      ...rollup,
      dimensions: rollup!.dimensions.map(
        (dimension) => `${dimension.name} = ${sql(dimension.expression)}`,
      ),
      measures: [...rollup!.measures],
      nullableColumns: [...rollup!.nullableColumns].sort(),
      definition: definition && {
        timestamp: sql(definition.timestamp),
        dimensions: definition.dimensions.map(({ name, definition: d }) => `${name} = ${sql(d)}`),
        where: definition.where.map(sql),
        states: definition.states.map(({ name, definition: state }) => `${name} = ${sql(state)}`),
      },
    }).toEqual({
      table: target,
      name: `${deployment}.noemata_rollup_${BY_SERVICE}`,
      hash: target!.slice(-8),
      grainMs: MINUTE,
      dimensions: ['ServiceName = ServiceName'],
      measures: ['Requests', 'Errors'],
      nullableColumns: [],
      from: null,
      ready: true,
      retired: false,
      retentionMs: null,
      covered: { fromMs: OLDEST_DAY, toMs: Number.POSITIVE_INFINITY },
      owner: { declaration: `${FILE}#by_service`, frame_id: HOST },
      definition: {
        timestamp: 'Timestamp',
        dimensions: ['ServiceName = ServiceName'],
        where: [],
        states: [
          `Errors__0 = sumSimpleStateIf(toUInt64(1), StatusCode = 'Error')`,
          'Requests__0 = sumSimpleState(toUInt64(1))',
        ],
      },
    });

    // The rollup holds every source row once, through the backfill or the view, and the stable view reads it.
    const counts = async (table: string) =>
      (
        await rows<{ requests: string | number }>(
          `SELECT toUInt64(sum(Requests__0)) AS requests FROM ${table}`,
        )
      )[0]!.requests;
    const [raw] = await rows<{ requests: string | number }>(
      `SELECT toUInt64(count()) AS requests FROM ${source}`,
    );
    expect(Number(await counts(target!))).toBe(Number(raw!.requests));
    expect(Number(await counts(`${deployment}.noemata_rollup_${BY_SERVICE}`))).toBe(
      Number(raw!.requests),
    );

    // Planning again finds the ready rollup under its hash and plans nothing.
    const again = await installer(clockAt(NOW + 2 * HOUR)).plan(declarations, signal);
    expect(again.tables.flatMap((table) => table.steps)).toEqual([]);

    // A revision that no longer declares the rollup retires it.
    const later = installer(clockAt(NOW + 3 * HOUR));
    const without = await later.plan({ ...declarations, tables: new Map([[source, []]]) }, signal);
    const retiring = await later.retiring(without, signal);
    expect(retiring).toEqual([
      { rollup: { table: qualified, name: target, declaration: `${FILE}#by_service` } },
    ]);
    await later.retire(without, retiring, signal);
    expect(await ledgerStates()).toEqual([{ state: 'retired', covered_from_ms: OLDEST_DAY }]);
    expect(
      (await discover(source, deployment, ledger)).rollups.map((found) => found.retired),
    ).toEqual([true]);

    // Prune drops nothing before the retention window has passed, and everything after it.
    const early = await later.planPrune(without, signal);
    expect(early.flatMap((table) => table.steps)).toEqual([]);
    const expired = installer(clockAt(Date.now() + RETIRED_RETENTION_MS + HOUR));
    const drops = await expired.planPrune(without, signal);
    expect(
      drops.flatMap((table) =>
        table.steps.map((step) =>
          'metadata' in step
            ? step.metadata.sql
            : 'ledger' in step
              ? step.ledger.changes
              : 'drain' in step
                ? 'drain'
                : step,
        ),
      ),
    ).toEqual([
      `DROP VIEW IF EXISTS ${deployment}.noemata_rollup_${BY_SERVICE}`,
      [{ invalidate: { name: target } }],
      `DROP VIEW IF EXISTS ${target}_mv`,
      'drain',
      `DROP TABLE IF EXISTS ${target}`,
      [{ remove: { name: target } }],
    ]);
    await expired.prune(drops, signal);
    expect(
      await rows(
        `SELECT name FROM system.tables WHERE database = '${deployment}' AND name LIKE 'noemata_rollup%'`,
      ),
    ).toEqual([]);
    expect(await ledgerStates()).toEqual([]);
    expect((await discover(source, deployment, ledger)).rollups).toEqual([]);
  });

  it('rebuilds a rollup declared after prune times out draining inserts', async () => {
    const { source, deployment, declarations, installer, ledgerStates } = await fixture();
    await insertSpans(source, spansBetween(OLDEST, NOW, 7 * MINUTE));
    const install = installer(clockAt(NOW));
    const plan = await install.plan(declarations, signal);
    await install.install(plan, signal);
    await install.activate(plan, signal);
    const [target] = [...plan.objects];
    const later = installer(clockAt(NOW + 3 * HOUR));
    const without = await later.plan({ ...declarations, tables: new Map([[source, []]]) }, signal);
    await later.retire(without, await later.retiring(without, signal), signal);

    const tableDrops: string[] = [];
    const stuck = stuckInsert(tableDrops);
    const expired = installer(clockAt(Date.now() + RETIRED_RETENTION_MS + HOUR), stuck);
    await expect(expired.prune(await expired.planPrune(without, signal), signal)).rejects.toSatisfy(
      drainFailure,
    );
    const objects = () =>
      rows<{ name: string }>(
        `SELECT name FROM system.tables WHERE database = '${deployment}' AND name LIKE 'noemata_rollup%' ORDER BY name`,
      );
    const leaf = target!.slice(target!.indexOf('.') + 1);
    expect({ objects: await objects(), ledger: await ledgerStates() }).toEqual({
      objects: [{ name: leaf }],
      ledger: [{ state: 'retired', covered_from_ms: null }],
    });

    // This row is absent from the target because prune dropped its materialized view.
    await insertSpans(source, [NOW + HOUR]);

    // Publication leaves the target in place when the insert outlasts its drain.
    const blocked = installer(clockAt(NOW + 4 * HOUR), stuck);
    await expect(
      blocked.install(await blocked.plan(declarations, signal), signal),
    ).rejects.toSatisfy(drainFailure);
    expect({ tableDrops, objects: await objects() }).toEqual({
      tableDrops: [],
      objects: [{ name: leaf }],
    });

    const again = installer(clockAt(NOW + 4 * HOUR));
    const declared = await again.plan(declarations, signal);
    await again.install(declared, signal);
    await again.activate(declared, signal);
    const [stored] = await rows<{ requests: string | number }>(
      `SELECT toUInt64(sum(Requests__0)) AS requests FROM ${target}`,
    );
    const [raw] = await rows<{ requests: string | number }>(
      `SELECT toUInt64(count()) AS requests FROM ${source}`,
    );
    expect({
      objects: await objects(),
      ledger: await ledgerStates(),
      stored: Number(stored!.requests),
    }).toEqual({
      objects: [{ name: `noemata_rollup_${BY_SERVICE}` }, { name: leaf }, { name: `${leaf}_mv` }],
      ledger: [{ state: 'ready', covered_from_ms: OLDEST_DAY }],
      stored: Number(raw!.requests),
    });
  });

  it('installs a rollup whose stored rows hold the counts of the raw table for each service and minute', async () => {
    const { source, declarations, installer } = await fixture();
    await insertSpans(source, spansBetween(OLDEST, NOW, 7 * MINUTE));
    const install = installer(clockAt(NOW));
    const plan = await install.plan(declarations, signal);
    await install.install(plan, signal);
    await install.activate(plan, signal);
    const [target] = [...plan.objects];
    const [raw, stored] = await Promise.all([
      rows<Record<string, unknown>>(
        `SELECT ServiceName, toString(toStartOfMinute(Timestamp, 'UTC')) AS Bucket, count() AS Requests, ` +
          `countIf(StatusCode = 'Error') AS Errors FROM ${source} ` +
          `GROUP BY ServiceName, Bucket ORDER BY ServiceName, Bucket`,
      ),
      rows<Record<string, unknown>>(
        `SELECT ServiceName, toString(_bucket) AS Bucket, sum(Requests__0) AS Requests, ` +
          `sum(Errors__0) AS Errors FROM ${target} ` +
          `GROUP BY ServiceName, Bucket ORDER BY ServiceName, Bucket`,
      ),
    ]);
    expect(raw.length).toBeGreaterThan(0);
    expect(stored).toEqual(raw);
  });

  it('replaces the target of a rollup whose content hash changed and retires the old one', async () => {
    const { source, qualified, declarations, installer, ledger } = await fixture();
    await insertSpans(source, spansBetween(OLDEST, NOW, 17 * MINUTE));
    const first = installer(clockAt(NOW));
    const installed = await first.plan(declarations, signal);
    await first.install(installed, signal);
    await first.activate(installed, signal);
    const [old] = [...installed.objects];

    // The hash of the same declaration changes, as an upgrade that changes the hash inputs does.
    const [declared] = declarations.tables.get(source)!;
    if (declared === undefined || !('rollup' in declared.resource)) {
      throw new Error('expected the rollup declaration');
    }
    const changed: DeclaredResource = {
      ...declared,
      resource: { rollup: { ...declared.resource.rollup, where: "ServiceName != ''" } },
    };
    const later = installer(clockAt(NOW + HOUR));
    const replacing = { ...declarations, tables: new Map([[source, [changed]]]) };
    const plan = await later.plan(replacing, signal);
    const [renamed] = [...plan.objects];
    const retiring = await later.retiring(plan, signal);
    await later.install(plan, signal);
    await later.activate(plan, signal);
    await later.retire(plan, retiring, signal);

    const entries = ledgerRollups((await ledger.read([source], signal))[0]!);
    expect({
      renamed: renamed !== old,
      retiring,
      ledger: Object.fromEntries(
        entries.map((entry) => [
          entry.name === old ? 'old' : entry.name === renamed ? 'new' : entry.name,
          { state: entry.state, coveredFromOldestDay: entry.covered?.fromMs === OLDEST_DAY },
        ]),
      ),
    }).toEqual({
      renamed: true,
      retiring: [{ rollup: { table: qualified, name: old, declaration: `${FILE}#by_service` } }],
      ledger: {
        old: { state: 'retired', coveredFromOldestDay: true },
        new: { state: 'ready', coveredFromOldestDay: true },
      },
    });
  });

  it('plans the stable view of a ready rollup again when activating it failed', async () => {
    const { source, deployment, declarations, installer } = await fixture();
    await insertSpans(source, spansBetween(OLDEST, NOW, 41 * MINUTE));
    const failing = installer(clockAt(NOW), (inner) => ({
      ...inner,
      command: async (statement, commandSignal) => {
        if (statement.startsWith('CREATE OR REPLACE VIEW')) {
          throw new Error('Code: 497. ACCESS_DENIED');
        }
        return inner.command(statement, commandSignal);
      },
    }));
    const plan = await failing.plan(declarations, signal);
    await failing.install(plan, signal);
    await expect(failing.activate(plan, signal)).rejects.toSatisfy(ResourceStepError.is);

    const retry = installer(clockAt(NOW + HOUR));
    const replanned = await retry.plan(declarations, signal);
    const [target] = [...replanned.objects];
    const stable = `noemata_rollup_${BY_SERVICE}`;
    expect(
      replanned.tables.flatMap((table) =>
        table.steps.map((step) => ('swap' in step ? step.swap.sql : '')),
      ),
    ).toEqual([`CREATE OR REPLACE VIEW ${deployment}.${stable} AS SELECT * FROM ${target}`]);
    await retry.activate(replanned, signal);
    expect(
      await rows(
        `SELECT name FROM system.tables WHERE database = '${deployment}' AND name = '${stable}'`,
      ),
    ).toEqual([{ name: stable }]);
    expect((await retry.plan(declarations, signal)).tables.flatMap((table) => table.steps)).toEqual(
      [],
    );
  });

  it('leaves the ledger at creating when the view fails, and recreates the rollup on the next installation', async () => {
    const { source, deployment, declarations, installer, ledgerStates, ledger } = await fixture();
    await insertSpans(source, spansBetween(OLDEST, NOW, 41 * MINUTE));
    const failing = installer(clockAt(NOW), (inner) => ({
      ...inner,
      command: async (statement, commandSignal) => {
        if (statement.startsWith('CREATE MATERIALIZED VIEW')) {
          throw new Error('Code: 497. ACCESS_DENIED');
        }
        return inner.command(statement, commandSignal);
      },
    }));
    const plan = await failing.plan(declarations, signal);
    await expect(failing.install(plan, signal)).rejects.toSatisfy(ResourceStepError.is);
    expect(await ledgerStates()).toEqual([{ state: 'creating', covered_from_ms: null }]);
    const [rollup] = (await discover(source, deployment, ledger)).rollups;
    expect({ ready: rollup!.ready, covered: rollup!.covered }).toEqual({
      ready: false,
      covered: null,
    });

    const repair = installer(clockAt(NOW + MINUTE));
    const replanned = await repair.plan(declarations, signal);
    expect(
      replanned.tables
        .flatMap((table) => table.steps)
        .slice(0, 3)
        .map((step) => ('metadata' in step ? step.metadata.sql : 'drain' in step ? 'drain' : '')),
    ).toEqual([
      expect.stringMatching(/^DROP VIEW IF EXISTS \S+_mv$/),
      'drain',
      expect.stringMatching(/^DROP TABLE IF EXISTS /),
    ]);
    await repair.install(replanned, signal);
    await repair.activate(replanned, signal);
    expect(await ledgerStates()).toEqual([{ state: 'ready', covered_from_ms: OLDEST_DAY }]);
  });
  it('drains inserts before dropping the leftover target of an async rollup', async () => {
    const { source, deployment, declarations, installer } = await fixture();
    await insertSpans(source, spansBetween(OLDEST, NOW, 41 * MINUTE));
    const background: ResourceDeclarations = {
      ...declarations,
      tables: new Map([
        [
          source,
          declarations.tables.get(source)!.map((declared) => ({ ...declared, async: true })),
        ],
      ]),
    };
    // The failed view creation leaves the target and a ledger entry in `creating`.
    const failing = installer(clockAt(NOW), (inner) => ({
      ...inner,
      command: async (statement, commandSignal) => {
        if (statement.startsWith('CREATE MATERIALIZED VIEW')) {
          throw new Error('Code: 497. ACCESS_DENIED');
        }
        return inner.command(statement, commandSignal);
      },
    }));
    await expect(failing.install(await failing.plan(background, signal), signal)).rejects.toSatisfy(
      ResourceStepError.is,
    );

    const tableDrops: string[] = [];
    const blocked = installer(clockAt(NOW + MINUTE), stuckInsert(tableDrops));
    await expect(blocked.install(await blocked.plan(background, signal), signal)).rejects.toSatisfy(
      drainFailure,
    );
    expect({
      tableDrops,
      objects: await rows<{ name: string }>(
        `SELECT name FROM system.tables WHERE database = '${deployment}' AND name LIKE 'noemata_rollup%'`,
      ),
    }).toEqual({ tableDrops: [], objects: [{ name: expect.stringMatching(/^noemata_rollup/) }] });
  });

  it('replaces the target and view left by an interrupted installation', async () => {
    const { source, deployment, declarations, installer, ledger, ledgerStates } = await fixture();
    await insertSpans(source, spansBetween(OLDEST, NOW, 41 * MINUTE));
    // The target is created, then the probe fails before view creation.
    const interrupted = installer(clockAt(NOW), (inner) => ({
      ...inner,
      command: async (statement, commandSignal) => {
        if (statement.includes('read_overflow_mode')) {
          throw new Error('Code: 159. TIMEOUT_EXCEEDED');
        }
        return inner.command(statement, commandSignal);
      },
    }));
    const plan = await interrupted.plan(declarations, signal);
    await expect(interrupted.install(plan, signal)).rejects.toSatisfy(ResourceStepError.is);
    const stopped = await ledgerStates();
    const [target] = [...plan.objects];
    // This orphaned view writes rows into the target recorded as creating.
    await sql.command(
      `CREATE MATERIALIZED VIEW ${target}_mv TO ${target} AS ` +
        `SELECT ServiceName, toStartOfMinute(Timestamp) AS _bucket, toUInt64(count()) AS Requests__0 FROM ${source} GROUP BY ALL`,
      signal,
    );
    await insertSpans(source, spansBetween(NOW, NOW + HOUR, 13 * MINUTE));

    const retry = installer(clockAt(NOW + HOUR));
    const replanned = await retry.plan(declarations, signal);
    await retry.install(replanned, signal);
    await retry.activate(replanned, signal);
    await insertSpans(source, spansBetween(Date.now() + HOUR, Date.now() + 2 * HOUR, 11 * MINUTE));
    const [counts] = await rows<{ raw: string | number; rollup: string | number }>(
      `SELECT (SELECT count() FROM ${source}) AS raw, (SELECT sum(Requests__0) FROM ${target}) AS rollup`,
    );
    expect({ stopped, rollup: Number(counts!.rollup) }).toEqual({
      stopped: [{ state: 'creating', covered_from_ms: null }],
      rollup: Number(counts!.raw),
    });
    await viewCutover(source, deployment, ledger);
  });

  it('retries late view creation without double-counting rows', async () => {
    const { source, declarations, installer } = await fixture();
    await insertSpans(source, spansBetween(OLDEST, NOW, 41 * MINUTE));
    // Advance the server clock after the first view creation and insert rows
    // between the first and second cutovers.
    let created = 0;
    const slow = installer(clockAt(NOW), (inner) => ({
      ...inner,
      query: async <T>(statement: string, parameters: Record<string, unknown>, s: AbortSignal) => {
        const result = await inner.query<T>(statement, parameters, s);
        if (created === 0 || !statement.includes('AS now_ms')) {
          return result;
        }
        return result.map((row) => ({
          now_ms: String(Number((row as { now_ms: string }).now_ms) + 2 * MINUTE),
        })) as T[];
      },
      command: async (statement, commandSignal) => {
        await inner.command(statement, commandSignal);
        if (statement.startsWith('CREATE MATERIALIZED VIEW') && ++created === 1) {
          await insertSpans(source, spansBetween(Date.now() + MINUTE, Date.now() + 90_000, 5_000));
        }
      },
    }));
    const plan = await slow.plan(declarations, signal);
    await slow.install(plan, signal);
    await slow.activate(plan, signal);
    expect(created).toBe(2);
    const [target] = [...plan.objects];
    const [counts] = await rows<{ raw: string | number; rollup: string | number }>(
      `SELECT (SELECT count() FROM ${source}) AS raw, (SELECT sum(Requests__0) FROM ${target}) AS rollup`,
    );
    expect(Number(counts!.rollup)).toBe(Number(counts!.raw));
  });

  it('probes the rollup query before creating its view', async () => {
    const { source, deployment, declarations, installer, ledgerStates } = await fixture();
    const failing: DeclaredResource = {
      name: `${FILE}#status_sum`,
      table: SPANS,
      async: false,
      frameId: HOST,
      resource: { rollup: { grain: '1m', dimensions: ['ServiceName'], measures: ['StatusSum'] } },
    };
    await insertSpans(source, [Date.now() - MINUTE]);
    const first = installer(clockAt(NOW));
    const plan = await first.plan(
      { ...declarations, tables: new Map([[source, [failing]]]) },
      signal,
    );
    await expect(first.install(plan, signal)).rejects.toSatisfy(
      (error) =>
        ResourceStepError.is(error) &&
        ResourceProbeError.is(error.cause) &&
        /Run the query of \S+_mv over the last hour of \S+ failed; the materialized view was not created: Cannot parse string 'Error' as UInt64/.test(
          error.message,
        ),
    );
    expect(await ledgerStates()).toEqual([{ state: 'creating', covered_from_ms: null }]);
    expect(
      await rows(
        `SELECT name FROM system.tables WHERE database = '${deployment}' AND name LIKE 'noemata_rollup%_mv'`,
      ),
    ).toEqual([]);
    await insertSpans(source, [Date.now()]);
  });
  it('records the owner in the target comment, and a new frame on the next publication', async () => {
    const { source, deployment, declarations, installer, ledger } = await fixture();
    await insertSpans(source, spansBetween(OLDEST, NOW, 17 * MINUTE));
    const publish = async (published: ResourceDeclarations) => {
      const next = installer(clockAt(NOW));
      const plan = await next.plan(published, signal);
      await next.install(plan, signal);
      await next.activate(plan, signal);
    };
    const comments = async () =>
      (
        await rows<{ comment: string }>(
          `SELECT comment FROM system.tables WHERE database = '${deployment}' AND name LIKE 'noemata_rollup%' AND engine LIKE '%MergeTree'`,
        )
      ).map(({ comment }) => comment);
    await publish(declarations);
    const before = await comments();
    await publish({
      ...declarations,
      tables: new Map(
        [...declarations.tables].map(([table, list]) => [
          table,
          list.map((declared) => ({ ...declared, frameId: 'services' })),
        ]),
      ),
    });
    const [rollup] = (await discover(source, deployment, ledger)).rollups;
    const declaration = `${FILE}#by_service`;
    expect({ before, after: await comments(), owner: rollup!.owner }).toEqual({
      before: [resourceComment({ declaration, frame_id: HOST })],
      after: [resourceComment({ declaration, frame_id: 'services' })],
      owner: { declaration, frame_id: 'services' },
    });
  });
});

describe('the retirement of an undeclared column', () => {
  it('keeps the column for the retention window, drops it after, and forgets a column declared again', async () => {
    const { source, qualified, declarations, installer, ledger } = await fixture();
    const column: DeclaredResource = {
      name: `${FILE}#status`,
      table: SPANS,
      async: false,
      frameId: HOST,
      resource: { column: { expression: 'lower(StatusCode)' } },
    };
    const withColumn = { ...declarations, tables: new Map([[source, [column]]]) };
    const withoutColumn = { ...declarations, tables: new Map([[source, []]]) };
    const columns = async () =>
      (
        await rows<{ name: string }>(
          `SELECT name FROM system.columns WHERE database = currentDatabase() AND table = '${source}' AND name LIKE '__nm_%'`,
        )
      ).map(({ name }) => name);
    const retiredRows = async () =>
      recordedFields((await ledger.read([source], signal))[0]!)
        .filter(({ retiredAtMs }) => retiredAtMs !== null)
        .map(({ name }) => `${source}#${name}`);

    const install = installer(clockAt(NOW));
    await install.install(await install.plan(withColumn, signal), signal);
    const [name] = await columns();

    // Undeclared, the column is retired, and a prune inside the window keeps it.
    const retire = installer(clockAt(NOW + HOUR));
    const undeclared = await retire.plan(withoutColumn, signal);
    const retiring = await retire.retiring(undeclared, signal);
    await retire.retire(undeclared, retiring, signal);
    await retire.prune(await retire.planPrune(undeclared, signal), signal);
    const inWindow = { columns: await columns(), retired: await retiredRows() };

    // Declared again, the retirement is forgotten.
    const redeclare = installer(clockAt(NOW + 2 * HOUR));
    const declared = await redeclare.plan(withColumn, signal);
    await redeclare.retire(declared, await redeclare.retiring(declared, signal), signal);
    const redeclared = await retiredRows();

    // Undeclared again, the window starts over, and a prune after it drops the column and its row.
    const again = installer(clockAt(NOW + 3 * HOUR));
    const dropped = await again.plan(withoutColumn, signal);
    await again.retire(dropped, await again.retiring(dropped, signal), signal);
    const after = installer(clockAt(NOW + 3 * HOUR + RETIRED_RETENTION_MS));
    await after.prune(await after.planPrune(dropped, signal), signal);

    expect({
      retiring,
      inWindow,
      redeclared,
      afterWindow: { columns: await columns(), retired: await retiredRows() },
    }).toEqual({
      retiring: [
        {
          accelerator: {
            kind: 'column',
            name,
            table: qualified,
            declaration: `${FILE}#status`,
            comment: resourceComment({ declaration: `${FILE}#status`, frame_id: HOST }),
          },
        },
      ],
      inWindow: { columns: [name], retired: [`${source}#${name}`] },
      redeclared: [],
      afterWindow: { columns: [], retired: [] },
    });
  });
});

describe('a column with normalized stored expression text', () => {
  it('does not rematerialize the column on the next publication', async () => {
    const { source, declarations, installer } = await fixture();
    const column = (key: string, expression: string, type: string): DeclaredResource => ({
      name: `${FILE}#${key}`,
      table: SPANS,
      async: false,
      frameId: HOST,
      resource: { column: { expression, type } },
    });
    const withColumns = {
      ...declarations,
      tables: new Map([
        [
          source,
          [
            column('status', "nullif(StatusCode, '')", 'Nullable(String)'),
            column('failed', "CASE WHEN StatusCode = 'Error' THEN 1 ELSE 0 END", 'UInt8'),
          ],
        ],
      ]),
    };
    const install = installer(clockAt(NOW));
    await install.install(await install.plan(withColumns, signal), signal);
    const stored = (
      await rows<{ default_expression: string }>(
        `SELECT default_expression FROM system.columns WHERE database = currentDatabase() AND table = '${source}' AND name LIKE '__nm_%' ORDER BY position`,
      )
    ).map(({ default_expression }) => default_expression);

    const again = await installer(clockAt(NOW + HOUR)).plan(withColumns, signal);

    expect({ stored, steps: again.tables.flatMap((table) => table.steps) }).toEqual({
      stored: ["nullIf(StatusCode, '')", "multiIf(StatusCode = 'Error', 1, 0)"],
      steps: [],
    });
  });
});

describe('deployments with the same name', () => {
  it('rejects rollup objects owned by another deployment and leaves them working', async () => {
    const { source, deployment, declarations, installer } = await fixture();
    await insertSpans(source, spansBetween(OLDEST, NOW, 41 * MINUTE));
    const first = installer(clockAt(NOW));
    const plan = await first.plan(declarations, signal);
    await first.install(plan, signal);
    await first.activate(plan, signal);
    const [target] = [...plan.objects];

    // The second deployment uses the same name and telemetry database, with a separate ledger.
    const other = new ClickHouseResourceInstaller({
      sql,
      ledger: fileResourceLedger({
        layers: resourceLedgerLayers(
          new HostWorkingDirectory({ cwd: join(root, `${deployment}_other`) }),
        ),
        database: current,
        signal,
      }),
      deployment,
      database: current,
      logger,
      clock: clockAt(NOW + HOUR),
      onProgress: () => {},
    });
    const conflict = async (planned: ResourceDeclarations) =>
      other.plan(planned, signal).then(
        () => null,
        (error: unknown) => (ResourceObjectConflictError.is(error) ? error.objects : error),
      );
    const rollup = declarations.tables.get(source)![0]!;
    const changed: DeclaredResource = {
      ...rollup,
      resource: { rollup: { grain: '1m', dimensions: ['ServiceName'], measures: ['Requests'] } },
    };
    const stable = `${deployment}.noemata_rollup_${BY_SERVICE}`;
    const [counts] = await rows<{ requests: string | number }>(
      `SELECT toUInt64(sum(Requests__0)) AS requests FROM ${stable}`,
    );
    expect({
      same: await conflict(declarations),
      // The alternate shape has its own target and shares the stable view.
      changed: await conflict({ ...declarations, tables: new Map([[source, [changed]]]) }),
      untouched: (await installer(clockAt(NOW + HOUR)).plan(declarations, signal)).tables.flatMap(
        ({ steps }) => steps,
      ),
      requests: Number(counts!.requests),
    }).toEqual({
      same: [stable, target, `${target}_mv`].sort(),
      changed: [stable],
      untouched: [],
      requests: spansBetween(OLDEST, NOW, 41 * MINUTE).length,
    });
  });
});

describe('accelerator ownership', () => {
  it('retires recorded accelerators and forgets one dropped outside Noemata', async () => {
    const { source, qualified, declarations, installer, ledger } = await fixture();
    const column = (key: string, expression: string): DeclaredResource => ({
      name: `${FILE}#${key}`,
      table: SPANS,
      async: false,
      frameId: HOST,
      resource: { column: { expression } },
    });
    const declare = (list: DeclaredResource[]) => ({
      ...declarations,
      tables: new Map([[source, list]]),
    });
    const columns = async () =>
      (
        await rows<{ name: string }>(
          `SELECT name FROM system.columns WHERE database = currentDatabase() AND table = '${source}' AND name LIKE '__nm_%' ORDER BY name`,
        )
      ).map(({ name }) => name);
    const owned = async () =>
      recordedFields((await ledger.read([source], signal))[0]!).map(({ name, retiredAtMs }) => ({
        name,
        retired: retiredAtMs !== null,
      }));

    // This deployment's ledger does not record the other deployment's column.
    await sql.command(
      `ALTER TABLE ${source} ADD COLUMN __nm_foreign String MATERIALIZED lower(ServiceName)`,
      signal,
    );
    const install = installer(clockAt(NOW));
    await install.install(
      await install.plan(
        declare([column('lower', 'lower(StatusCode)'), column('upper', 'upper(StatusCode)')]),
        signal,
      ),
      signal,
    );
    const installed = { columns: await columns(), owned: await owned() };
    const [kept, lost] = installed.owned.map(({ name }) => name);

    // Drop one recorded column outside Noemata, then remove both declarations.
    await sql.command(`ALTER TABLE ${source} DROP COLUMN ${lost}`, signal);
    const retire = installer(clockAt(NOW + HOUR));
    const undeclared = await retire.plan(declare([]), signal);
    const retiring = await retire.retiring(undeclared, signal);
    await retire.retire(undeclared, retiring, signal);
    const retired = await owned();

    const expired = installer(clockAt(Date.now() + RETIRED_RETENTION_MS + HOUR));
    await expired.prune(await expired.planPrune(undeclared, signal), signal);

    expect({
      installed,
      retiring,
      retired,
      pruned: { columns: await columns(), owned: await owned() },
    }).toEqual({
      installed: {
        columns: [kept, lost, '__nm_foreign'].sort(),
        owned: [
          { name: kept, retired: false },
          { name: lost, retired: false },
        ],
      },
      retiring: [
        {
          accelerator: {
            kind: 'column',
            name: kept,
            table: qualified,
            declaration: `${FILE}#lower`,
            comment: resourceComment({ declaration: `${FILE}#lower`, frame_id: HOST }),
          },
        },
      ],
      retired: [{ name: kept, retired: true }],
      pruned: { columns: ['__nm_foreign'], owned: [] },
    });
  });

  it('retires a recorded column that discovery omits because another column stores its expression', async () => {
    const { source, qualified, declarations, installer, ledger } = await fixture();
    const lower: DeclaredResource = {
      name: `${FILE}#lower`,
      table: SPANS,
      async: false,
      frameId: HOST,
      resource: { column: { expression: 'lower(StatusCode)' } },
    };
    const install = installer(clockAt(NOW));
    await install.install(
      await install.plan({ ...declarations, tables: new Map([[source, [lower]]]) }, signal),
      signal,
    );
    const [recorded] = recordedFields((await ledger.read([source], signal))[0]!);
    // Discovery sees the exact-expression column first and omits the generated column.
    await sql.command(
      `ALTER TABLE ${source} ADD COLUMN status_lower String MATERIALIZED lower(StatusCode) FIRST`,
      signal,
    );
    const hidden = !(await discover(source, '', ledger)).columns
      .values()
      .some(({ name }) => name === recorded!.name);

    const retire = installer(clockAt(NOW + HOUR));
    const undeclared = await retire.plan(
      { ...declarations, tables: new Map([[source, []]]) },
      signal,
    );
    const retiring = await retire.retiring(undeclared, signal);
    await retire.retire(undeclared, retiring, signal);
    const retired = recordedFields((await ledger.read([source], signal))[0]!).map(
      ({ name, retiredAtMs }) => ({ name, retired: retiredAtMs !== null }),
    );
    const expired = installer(clockAt(Date.now() + RETIRED_RETENTION_MS + HOUR));
    await expired.prune(await expired.planPrune(undeclared, signal), signal);
    const columns = (
      await rows<{ name: string }>(
        `SELECT name FROM system.columns WHERE database = currentDatabase() AND table = '${source}' AND default_kind = 'MATERIALIZED'`,
      )
    ).map(({ name }) => name);

    expect({ hidden, retiring, retired, columns }).toEqual({
      hidden: true,
      retiring: [
        {
          accelerator: {
            kind: 'column',
            name: recorded!.name,
            table: qualified,
            declaration: `${FILE}#lower`,
            comment: resourceComment({ declaration: `${FILE}#lower`, frame_id: HOST }),
          },
        },
      ],
      retired: [{ name: recorded!.name, retired: true }],
      columns: ['status_lower'],
    });
  });
});

describe('one physical table that views name bare and qualified', () => {
  it('plans it as one table with one ledger, keeps the columns both names declare, and finds its rollup under either name', async () => {
    const { source, qualified, deployment, declarations, installer, ledger } = await fixture();
    await insertSpans(source, spansBetween(OLDEST, NOW, 41 * MINUTE));
    const qualifiedSpans = '@opentelemetry/views/traces#qualified_spans';
    const binding = declarations.views.get(SPANS)!.table;
    const column = (key: string, table: string, expression: string): DeclaredResource => ({
      name: `${FILE}#${key}`,
      table,
      async: false,
      frameId: HOST,
      resource: { column: { expression } },
    });
    const both: ResourceDeclarations = {
      tables: new Map([
        [
          source,
          [...declarations.tables.get(source)!, column('lower', SPANS, 'lower(StatusCode)')],
        ],
        [qualified, [column('upper', qualifiedSpans, 'upper(StatusCode)')]],
      ]),
      views: new Map([
        [SPANS, resourceTable(binding)],
        [qualifiedSpans, resourceTable({ ...binding, table: qualified })],
      ]),
      errors: new Map(),
      tableDeclarations: [],
    };

    const install = installer(clockAt(NOW));
    const plan = await install.plan(both, signal);
    await install.install(plan, signal);
    await install.activate(plan, signal);
    const [target] = [...plan.objects];

    const again = installer(clockAt(NOW + HOUR));
    const replanned = await again.plan(both, signal);
    const [bare, named] = await Promise.all([
      discover(source, deployment, ledger),
      discover(qualified, deployment, ledger),
    ]);
    expect({
      planned: plan.tables.map(({ table }) => table),
      replanned: replanned.tables.flatMap(({ steps }) => steps),
      retiring: await again.retiring(replanned, signal),
      ledgers: await ledger.tables(signal),
      columns: (
        await rows<{ name: string }>(
          `SELECT name FROM system.columns WHERE database = currentDatabase() AND table = '${source}' AND name LIKE '__nm_%'`,
        )
      ).length,
      rollups: {
        bare: bare.rollups.map(({ table, ready }) => ({ table, ready })),
        qualified: named.rollups.map(({ table, ready }) => ({ table, ready })),
      },
    }).toEqual({
      planned: [qualified],
      replanned: [],
      retiring: [],
      ledgers: [qualified],
      columns: 2,
      rollups: {
        bare: [{ table: target, ready: true }],
        qualified: [{ table: target, ready: true }],
      },
    });
  });
});

describe('a changed default database', () => {
  it('rejects a bare-table rollup when its objects remain in the former deployment database', async () => {
    const { source, deployment, declarations, installer, layers } = await fixture();
    await insertSpans(source, spansBetween(OLDEST, NOW, 41 * MINUTE));
    const first = installer(clockAt(NOW));
    const plan = await first.plan(declarations, signal);
    await first.install(plan, signal);
    await first.activate(plan, signal);
    const [target] = [...plan.objects];

    // The same bare table name in another database, which the new default resolves it to.
    const other = `${deployment}_other`;
    await sql.command(`CREATE DATABASE ${other}`, signal);
    const otherClient = createTestClient({ database: other });
    try {
      await sql.command(`CREATE TABLE ${other}.${source} AS ${source}`, signal);
      const otherSQL = clickhouseResourceSQL(otherClient);
      const otherLedger = fileResourceLedger({ layers, database: other, signal });
      const switched = new ClickHouseResourceInstaller({
        sql: otherSQL,
        ledger: otherLedger,
        deployment,
        database: other,
        logger,
        clock: clockAt(NOW + HOUR),
        onProgress: () => {},
      });

      // The rollup keeps its name in the deployment's database, and the ledger
      // of the table in the new default database does not record it.
      expect({
        discovered: (await discover(source, deployment, otherLedger, otherSQL)).rollups,
        conflict: await switched.plan(declarations, signal).then(
          () => null,
          (error: unknown) => (ResourceObjectConflictError.is(error) ? error.objects : error),
        ),
      }).toEqual({
        discovered: [],
        conflict: [`${deployment}.noemata_rollup_${BY_SERVICE}`, target, `${target}_mv`].sort(),
      });
    } finally {
      await otherClient.close();
      await sql.command(`DROP DATABASE IF EXISTS ${other}`, signal);
    }
  });
});

/** The fields every accelerator of `ledger` records. */
function recordedFields(ledger: TableLedger) {
  return ledgerAccelerators(ledger).map((accelerator) => acceleratorFields(accelerator).fields);
}
