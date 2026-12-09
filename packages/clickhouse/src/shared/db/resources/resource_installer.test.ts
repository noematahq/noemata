import { describe, expect, it } from 'vitest';
import type { ResourceTable } from '@noemata/frames/shared/db/resources/resolve_resource_table.ts';
import type { DeclaredResource } from '@noemata/db/resources/db_resource.ts';
import type { ResourceDeclarations } from '@noemata/frames/shared/store/frame_store.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { q } from '@noemata/sql/query_node.ts';
import type { TableFixture } from '@noemata/frames/shared/testing/view_fixtures.ts';
import { resourceTableOf } from '@noemata/frames/shared/testing/resource_table.ts';
import {
  fakeClock,
  fakeResourceSQL,
  serverTimeAnswer,
  tableColumnsAnswer,
  type FakeAnswer,
} from '../../testing/fake_resource_sql.ts';
import { memoryResourceLedger } from '../../testing/memory_resource_ledger.ts';
import { parameterizedRelationOf } from '../../testing/clickhouse_view_fixtures.ts';
import {
  ClickHouseResourceInstaller,
  NO_ADOPTIONS,
  type AdoptionApproval,
} from './resource_installer.ts';
import { ledgerResourceFields, type LedgerRollup } from './resource_ledger.ts';
import { serverClock } from './run_resource_steps.ts';
import {
  MissingResourceGrantsError,
  ResourceDeclarationsError,
  UnsupportedResourcesError,
} from './resource_install_errors.ts';

/** Builds a resource table for a binding with no placeholder values. */
function resourceTable(binding: TableFixture): ResourceTable {
  return resourceTableOf(binding.table, parameterizedRelationOf('spans', binding));
}

const logger = new ServerLoggerProvider({ level: 'error' }).get();

const FILE = '@frames/acceleration/otel.resources.json';
const SPANS = '@opentelemetry/views/traces#spans';
/** The frame hosting the fixture resources file. */
const HOST = '@opentelemetry/views/traces';
const NOW = Date.UTC(2026, 0, 1);

const BINDING: TableFixture = {
  table: 'otel_traces',
  timestamp: q.cached.syntax.expression('Timestamp'),
  scalars: new Map([
    ['Requests', { title: 'Requests', expression: 'count()' }],
    ['Errors', { title: 'Errors', expression: "countIf(StatusCode = 'Error')" }],
  ]),
};

function declared(
  key: string,
  resource: DeclaredResource['resource'],
  async = false,
): DeclaredResource {
  return { name: `${FILE}#${key}`, table: SPANS, async, frameId: HOST, resource };
}

const DECLARED: DeclaredResource[] = [
  declared('pod', { column: { expression: "ResourceAttributes['k8s.pod.name']" } }, true),
  declared('by_service', {
    rollup: { grain: '1m', dimensions: ['ServiceName'], measures: ['Requests'] },
  }),
  declared(
    'by_pod',
    {
      rollup: {
        grain: '1m',
        dimensions: ['ServiceName', { as: { pod: "ResourceAttributes['k8s.pod.name']" } }],
        measures: ['Errors', 'Requests'],
      },
    },
    true,
  ),
  declared('by_service_1h', {
    rollup: {
      grain: '1h',
      dimensions: ['ServiceName'],
      measures: ['Requests'],
      finer: `${FILE}#by_pod`,
    },
  }),
  declared('exact', {
    rollup: { grain: '7m', dimensions: ['ServiceName'], measures: ['Requests'] },
  }),
  declared('exact_1h', {
    rollup: {
      grain: '1h',
      dimensions: ['ServiceName'],
      measures: ['Requests'],
      finer: `${FILE}#exact`,
    },
  }),
];

function declarations(
  list: DeclaredResource[] = DECLARED.filter(({ name }) => !name.startsWith(`${FILE}#exact`)),
): ResourceDeclarations {
  return {
    tables: new Map([['otel_traces', list]]),
    views: new Map([[SPANS, resourceTable(BINDING)]]),
    errors: new Map(),
    tableDeclarations: [],
  };
}

/** The physical columns of `otel_traces`. */
const COLUMNS = ['Timestamp', 'ServiceName', 'StatusCode', 'ResourceAttributes'];

/** Fake catalog responses for an empty table and a fully privileged user. */
const ANSWERS: FakeAnswer[] = [
  tableColumnsAnswer(COLUMNS),
  // No object exists for a declared rollup.
  { includes: "concat(database, '.', name) IN", rows: () => [] },
  { includes: 'FROM system.tables WHERE', rows: () => [{ exists: false }] },
  { includes: 'CHECK GRANT', rows: () => [{ result: 1 }] },
  { includes: 'currentUser()', rows: () => [{ user: 'operator' }] },
  serverTimeAnswer(() => NOW),
  { includes: 'AS from_ms', rows: () => [] },
  // Every stored column the declarations leave untyped holds a string.
  {
    includes: 'DESCRIBE',
    rows: () =>
      Array.from({ length: 10 }, (_, i) => ({ name: `__nm_expression_${i}`, type: 'String' })),
  },
];

/** Summarizes each statement by operation and target. */
function summarize(log: readonly string[]): string[] {
  return log.map((sql) => {
    const object =
      /noemata_rollup_\w+/.exec(sql)?.[0] ??
      /__nm_[0-9a-f]{8}|noemata_resource_ledger/.exec(sql)?.[0];
    return `${sql.split(' ').slice(0, 3).join(' ')} … ${object ?? ''}`.trim();
  });
}

describe('ClickHouseResourceInstaller', () => {
  it('checks refusals before adoptions, and adoptions against the approval', async () => {
    const installer = new ClickHouseResourceInstaller({
      sql: fakeResourceSQL(ANSWERS),
      ledger: memoryResourceLedger(),
      deployment: 'noemata',
      database: 'default',
      logger,
      clock: fakeClock(NOW),
      onProgress: () => {},
    });
    const planned = await installer.plan(declarations(), new AbortController().signal);
    const adopting = {
      ...planned,
      adoptions: [{ table: 'default.otel_logs', resource: 'otel_logs', replacedComment: null }],
    };
    const refused = {
      ...adopting,
      refusals: [
        { resource: 'otel_audit', table: 'default.otel_audit', reason: 'refused', ownership: null },
      ],
    };
    const outcome = (plan: typeof planned, approval: AdoptionApproval) => {
      try {
        installer.assertInstallable(plan, approval);
        return 'installable';
      } catch (error) {
        return error instanceof Error ? error.name : error;
      }
    };
    expect({
      refused: outcome(refused, { all: {} }),
      unapproved: outcome(adopting, NO_ADOPTIONS),
      approved: outcome(adopting, { tables: new Set(['default.otel_logs']) }),
      all: outcome(adopting, { all: {} }),
    }).toEqual({
      refused: 'UnsupportedResourcesError',
      unapproved: 'TableAdoptionRequiredError',
      approved: 'installable',
      all: 'installable',
    });
  });

  it('groups steps by async setting', async () => {
    const sql = fakeResourceSQL(ANSWERS);
    const installer = new ClickHouseResourceInstaller({
      sql,
      ledger: memoryResourceLedger(),
      deployment: 'noemata',
      database: 'default',
      logger,
      clock: fakeClock(NOW),
      onProgress: () => {},
    });
    const signal = new AbortController().signal;
    const plan = await installer.plan(declarations(), signal);
    expect({
      refusals: plan.refusals.map((refusal) => `${refusal.resource}: ${refusal.reason}`),
      async: [...plan.async].sort(),
      objects: [...plan.objects].sort(),
    }).toMatchInlineSnapshot(`
      {
        "async": [
          "@frames/acceleration/otel.resources.json#by_pod",
          "@frames/acceleration/otel.resources.json#by_service_1h",
          "@frames/acceleration/otel.resources.json#pod",
        ],
        "objects": [
          "noemata.noemata_rollup_by_pod_925e63__26669e2d",
          "noemata.noemata_rollup_by_service_1h_925e63__e5d5db28",
          "noemata.noemata_rollup_by_service_925e63__16984bf0",
        ],
        "refusals": [],
      }
    `);

    await installer.assertGrants(plan, signal);
    const phases: Record<string, string[]> = {};
    for (const phase of ['install', 'activate', 'converge'] as const) {
      const before = sql.log.length;
      await installer[phase](plan, signal);
      phases[phase] = summarize(sql.log.slice(before));
    }
    expect(phases).toMatchInlineSnapshot(`
      {
        "activate": [
          "CREATE OR REPLACE … noemata_rollup_by_service_925e63",
        ],
        "converge": [
          "ALTER TABLE default.otel_traces … __nm_231ccdcf",
          "CREATE OR REPLACE … noemata_rollup_by_pod_925e63",
          "CREATE OR REPLACE … noemata_rollup_by_service_1h_925e63",
        ],
        "install": [
          "CREATE DATABASE IF …",
          "ALTER TABLE default.otel_traces … __nm_231ccdcf",
          "ALTER TABLE default.otel_traces … __nm_231ccdcf",
          "CREATE TABLE noemata.noemata_rollup_by_service_925e63__16984bf0 … noemata_rollup_by_service_925e63__16984bf0",
          "SELECT ServiceName, toStartOfInterval(Timestamp, …",
          "CREATE MATERIALIZED VIEW … noemata_rollup_by_service_925e63__16984bf0_mv",
          "ALTER TABLE noemata.noemata_rollup_by_service_925e63__16984bf0 … noemata_rollup_by_service_925e63__16984bf0",
          "CREATE TABLE noemata.noemata_rollup_by_pod_925e63__26669e2d … noemata_rollup_by_pod_925e63__26669e2d",
          "SELECT ServiceName, pod, …",
          "CREATE MATERIALIZED VIEW … noemata_rollup_by_pod_925e63__26669e2d_mv",
          "ALTER TABLE noemata.noemata_rollup_by_pod_925e63__26669e2d … noemata_rollup_by_pod_925e63__26669e2d",
          "CREATE TABLE noemata.noemata_rollup_by_service_1h_925e63__e5d5db28 … noemata_rollup_by_service_1h_925e63__e5d5db28",
          "CREATE MATERIALIZED VIEW … noemata_rollup_by_service_1h_925e63__e5d5db28_mv",
          "ALTER TABLE noemata.noemata_rollup_by_service_1h_925e63__e5d5db28 … noemata_rollup_by_service_1h_925e63__e5d5db28",
        ],
      }
    `);
  });

  it('rejects every unsupported declaration before any installation statement', async () => {
    const sql = fakeResourceSQL(ANSWERS);
    const installer = new ClickHouseResourceInstaller({
      sql,
      ledger: memoryResourceLedger(),
      deployment: 'noemata',
      database: 'default',
      logger,
      clock: fakeClock(NOW),
      onProgress: () => {},
    });
    const signal = new AbortController().signal;
    const plan = await installer.plan(declarations(DECLARED), signal);
    expect(plan.refusals.map(({ resource, reason }) => ({ resource, reason }))).toEqual([
      { resource: `${FILE}#exact`, reason: 'grain "7m" does not divide the 10 minutes bucket' },
      {
        resource: `${FILE}#exact_1h`,
        reason:
          'the finer variant exact is refused: grain "7m" does not divide the 10 minutes bucket',
      },
    ]);
    await expect(installer.assertGrants(plan, signal)).rejects.toSatisfy(
      UnsupportedResourcesError.is,
    );
    await expect(installer.install(plan, signal)).rejects.toSatisfy(UnsupportedResourcesError.is);
    expect(sql.log).toEqual([]);
  });

  it('refuses declarations that read a column the table lacks or no column stores, and the projections that read them', async () => {
    const sql = fakeResourceSQL(ANSWERS);
    const installer = new ClickHouseResourceInstaller({
      sql,
      ledger: memoryResourceLedger(),
      deployment: 'noemata',
      database: 'default',
      logger,
      clock: fakeClock(NOW),
      onProgress: () => {},
    });
    const signal = new AbortController().signal;
    const binding: TableFixture = {
      ...BINDING,
      scalars: new Map([...BINDING.scalars, ['Kind', { title: 'Kind', expression: 'SpanKind' }]]),
    };
    const plan = await installer.plan(
      {
        ...declarations([
          declared('kind', { column: { expression: 'lower(SpanKind)' } }),
          declared('by_kind', { projection: { order_by: ['lower(SpanKind)', 'Timestamp'] } }),
          declared('by_upper', { projection: { order_by: ['upper(StatusCode)', 'Timestamp'] } }),
          declared('by_scalar', { projection: { order_by: ['Kind', 'Timestamp'] } }),
          declared('by_status', { projection: { order_by: ['StatusCode', 'Timestamp'] } }),
        ]),
        views: new Map([[SPANS, resourceTable(binding)]]),
      },
      signal,
    );
    expect(plan.refusals.map(({ resource, reason }) => ({ resource, reason }))).toEqual([
      { resource: `${FILE}#kind`, reason: 'the table has no column "SpanKind"' },
      {
        resource: `${FILE}#by_kind`,
        reason: `it names "${FILE}#kind", which cannot be installed`,
      },
      {
        resource: `${FILE}#by_upper`,
        reason:
          'no enabled column resource stores `upper(StatusCode)` on view table fixture#spans or a table it imports or derives from',
      },
      // `Kind` resolves to the physical column `SpanKind`, which this table lacks.
      { resource: `${FILE}#by_scalar`, reason: 'the table has no column "SpanKind"' },
    ]);
    await expect(installer.install(plan, signal)).rejects.toSatisfy(UnsupportedResourcesError.is);
    expect(sql.log).toEqual([]);
  });

  it('refuses every declaration on a table that does not exist', async () => {
    const sql = fakeResourceSQL([tableColumnsAnswer([]), ...ANSWERS.slice(1)]);
    const installer = new ClickHouseResourceInstaller({
      sql,
      ledger: memoryResourceLedger(),
      deployment: 'noemata',
      database: 'default',
      logger,
      clock: fakeClock(NOW),
      onProgress: () => {},
    });
    const signal = new AbortController().signal;
    const plan = await installer.plan(declarations(), signal);
    const reason = 'the table does not exist, or the account holds no grant on it';
    expect(
      plan.refusals.map(({ resource, table, reason }) => ({ resource, table, reason })),
    ).toEqual(
      ['pod', 'by_service', 'by_pod', 'by_service_1h'].map((name) => ({
        resource: `${FILE}#${name}`,
        table: 'default.otel_traces',
        reason,
      })),
    );
    await expect(installer.install(plan, signal)).rejects.toSatisfy(UnsupportedResourcesError.is);
    expect(sql.log).toEqual([]);
  });

  it('checks grants before installation and rejects invalid declarations', async () => {
    const sql = fakeResourceSQL([
      { includes: 'CHECK GRANT SELECT ON', rows: () => [{ result: 1 }] },
      { includes: 'CHECK GRANT', rows: () => [{ result: 0 }] },
      ...ANSWERS,
    ]);
    const installer = new ClickHouseResourceInstaller({
      sql,
      ledger: memoryResourceLedger(),
      deployment: 'noemata',
      database: 'default',
      logger,
      clock: fakeClock(NOW),
      onProgress: () => {},
    });
    const signal = new AbortController().signal;
    const plan = await installer.plan(declarations(), signal);
    await expect(installer.assertGrants(plan, signal)).rejects.toSatisfy(
      MissingResourceGrantsError.is,
    );
    expect(sql.log).toEqual([]);
    await expect(
      installer.plan(
        { ...declarations(), errors: new Map([[FILE, [new Error('the file is not JSON')]]]) },
        signal,
      ),
    ).rejects.toSatisfy(ResourceDeclarationsError.is);
  });

  it('plans the declarations of a table named bare and qualified as one qualified table', async () => {
    const qualifiedSpans = '@opentelemetry/views/traces#qualified_spans';
    const lower = declared('lower', { column: { expression: 'lower(StatusCode)' } });
    const upper = {
      ...declared('upper', { column: { expression: 'upper(StatusCode)' } }),
      table: qualifiedSpans,
    };
    const installer = new ClickHouseResourceInstaller({
      sql: fakeResourceSQL(ANSWERS),
      ledger: memoryResourceLedger(),
      deployment: 'noemata',
      database: 'default',
      logger,
      clock: fakeClock(NOW),
      onProgress: () => {},
    });
    const plan = await installer.plan(
      {
        tables: new Map([
          ['otel_traces', [lower]],
          ['default.otel_traces', [upper]],
        ]),
        views: new Map([
          [SPANS, resourceTable(BINDING)],
          [qualifiedSpans, resourceTable({ ...BINDING, table: 'default.otel_traces' })],
        ]),
        errors: new Map(),
        tableDeclarations: [],
      },
      new AbortController().signal,
    );
    expect({
      tables: plan.tables.map(({ table }) => table),
      declared: Object.fromEntries(
        [...plan.declared].map(([table, list]) => [table, list.map(({ name }) => name)]),
      ),
    }).toEqual({
      tables: ['default.otel_traces'],
      declared: { 'default.otel_traces': [lower.name, upper.name] },
    });
  });

  it('uses ClickHouse server time for installer timestamps and prune decisions', async () => {
    // The test server is months behind the machine clock.
    const sql = fakeResourceSQL(ANSWERS);
    const target = 'default.noemata_rollup_spans_old__0123abcd';
    const retired: LedgerRollup = {
      name: target,
      source: 'default.otel_traces',
      declaration: `${FILE}#old`,
      frameId: HOST,
      hash: '0123abcd'.padEnd(64, '0'),
      state: 'retired',
      cutoverMs: NOW - 1000,
      covered: { fromMs: NOW - 2000, toMs: NOW - 1000 },
      shape: {
        grainMs: 60_000,
        dimensions: [],
        measures: ['Requests'],
        from: null,
        stable: 'default.noemata_rollup_spans_old',
        materializedView: `${target}_mv`,
        retentionMs: null,
        definition: {
          timestamp: 'Timestamp',
          dimensions: [],
          where: [],
          states: [
            { name: 'Requests__0', sql: 'sumSimpleState(toUInt64(1))', merge: '{"simple":"sum"}' },
          ],
        },
      },
      createdAtMs: NOW - 3000,
      readyAtMs: NOW - 1000,
      retiredAtMs: NOW - 500,
      // This time is past on the machine and one minute ahead of the server.
      retainUntilMs: NOW + 60_000,
    };
    const installer = new ClickHouseResourceInstaller({
      sql,
      ledger: memoryResourceLedger(
        new Map([['default.otel_traces', { resources: [{ rollup: retired }] }]]),
      ),
      deployment: 'noemata',
      database: 'default',
      logger,
      clock: serverClock(sql),
      onProgress: () => {},
    });
    const signal = new AbortController().signal;
    const plan = await installer.plan(declarations(), signal);
    const created = plan.tables.flatMap(({ steps }) =>
      steps.flatMap((step) =>
        'ledger' in step
          ? step.ledger.changes.flatMap((change) =>
              'record' in change ? [ledgerResourceFields(change.record).createdAtMs] : [],
            )
          : [],
      ),
    );
    const pruned = (await installer.planPrune(plan, signal)).flatMap(({ steps }) => steps);
    expect({ created: [...new Set(created)], pruned }).toEqual({ created: [NOW], pruned: [] });
  });
});
