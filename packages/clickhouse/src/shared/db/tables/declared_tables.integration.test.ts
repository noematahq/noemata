import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import type { DeclaredResource } from '@noemata/db/resources/db_resource.ts';
import type { TableDeclaration } from '@noemata/db/resources/table_declaration.ts';
import type { PublishedTable } from '@noemata/frames/shared/db/resources/table_declaration.ts';
import type { ResourceDeclarations } from '@noemata/frames/shared/store/frame_store.ts';
import { resourceTableOf } from '@noemata/frames/shared/testing/resource_table.ts';
import { q } from '@noemata/sql/query_node.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { parameterizedRelationOf } from '../../testing/clickhouse_view_fixtures.ts';
import { createTestClient } from '../../testing/test_client.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';
import {
  TableAdoptionRequiredError,
  TableOwnershipError,
} from '../resources/resource_install_errors.ts';
import {
  ClickHouseResourceInstaller,
  NO_ADOPTIONS,
  type AdoptionApproval,
  type DeploymentResourcePlan,
} from '../resources/resource_installer.ts';
import { fileResourceLedger, resourceLedgerLayers } from '../resources/resource_ledger_store.ts';
import { clickhouseResourceSQL, type ResourceSQL } from '../resources/resource_sql.ts';
import { summarizeStep } from '../resources/resource_steps.ts';
import { tableOwnerComment } from './table_owner.ts';

const logger = new ServerLoggerProvider({ level: 'error' }).get();
const FILE = '@frames/tables.resources.json';

let client: ClickHouseClientLike;
let sql: ResourceSQL;
/** Temporary directory for the ledger files. */
let root: string;
/** The test connection's database. */
let current: string;
const lifetime = new AbortController();
const signal = lifetime.signal;

beforeAll(async () => {
  client = createTestClient();
  sql = clickhouseResourceSQL(client);
  root = await mkdtemp(join(tmpdir(), 'declared-tables-'));
  [{ database: current }] = (await sql.query<{ database: string }>(
    'SELECT currentDatabase() AS database',
    {},
    signal,
  )) as [{ database: string }];
});

afterAll(async () => {
  lifetime.abort();
  await client.close();
  await rm(root, { force: true, recursive: true });
});

/** The `events` entry of a deployment's resources file. */
function events(fields: Partial<TableDeclaration> = {}): TableDeclaration {
  return {
    managed: true,
    columns: {
      t: { type: 'DateTime', codec: 'Delta, ZSTD' },
      service: { type: 'LowCardinality(String)', default: "''", comment: 'The emitting service' },
      body: { type: 'String', codec: 'ZSTD(1)' },
    },
    engine: { merge_tree: {} },
    order_by: ['service', 'toStartOfHour(t)'],
    partition_by: 'toDate(t)',
    retention: { column: 't', keep: '7d' },
    indexes: { idx_body: { expression: 'lower(body)', type: 'tokenbf_v1(1024, 2, 0)' } },
    settings: { index_granularity: 4096, ttl_only_drop_parts: 1 },
    ...fields,
  };
}

interface Deployment {
  /** The table that the `events` entry declares, without its database. */
  table: string;
  /** `table` with the connection's database. */
  qualified: string;
  /** The deployment of `installer`. */
  name: string;
  installer: ClickHouseResourceInstaller;
  /** The statements `installer` sent that return no rows. */
  commands: string[];
  /** A second deployment that declares the same table. */
  other(): Deployment;
  declared(table: TableDeclaration): PublishedTable;
  declarations(table: TableDeclaration | null): ResourceDeclarations;
}

function deployment(): Deployment {
  const prefix = uniqueTestPrefix('tables');
  const table = `${prefix}_events`;
  const open = (name: string): Deployment => {
    const commands: string[] = [];
    const layers = resourceLedgerLayers(new HostWorkingDirectory({ cwd: join(root, name) }));
    const declared = (declaration: TableDeclaration): PublishedTable => ({
      resource: `${FILE}#events`,
      name: table,
      table: declaration,
    });
    return {
      table,
      qualified: `${current}.${table}`,
      name,
      commands,
      installer: new ClickHouseResourceInstaller({
        sql: {
          query: sql.query,
          command: (statement, held) => {
            commands.push(statement);
            return sql.command(statement, held);
          },
        },
        ledger: fileResourceLedger({ layers, database: current, signal }),
        deployment: name,
        database: current,
        logger,
        clock: { now: async () => Date.now(), sleep: async () => {} },
        onProgress: () => {},
      }),
      other: () => open(`${prefix}_b`),
      declared,
      declarations: (declaration) => ({
        tables: new Map(),
        views: new Map(),
        errors: new Map(),
        tableDeclarations: declaration === null ? [] : [declared(declaration)],
      }),
    };
  };
  return open(`${prefix}_a`);
}

/** What a plan reports, with the description of each step. */
function summary(plan: DeploymentResourcePlan) {
  return {
    steps: plan.tables.flatMap(({ steps }) => steps.map((step) => summarizeStep(step).description)),
    changes: plan.tables.flatMap(({ changes }) =>
      changes.map(({ kind, change }) => `${change} ${kind}`),
    ),
    refusals: plan.refusals.map(({ reason }) => reason),
    notices: plan.notices.map(({ message }) => message),
    releases: plan.releases.map(({ table }) => table),
    adoptions: plan.adoptions,
  };
}

const NOTHING = { steps: [], changes: [], refusals: [], notices: [], releases: [], adoptions: [] };

/**
 * Plans and runs the phases of a publication that adopts the tables
 * `adoption` approves, in the order `publicationResources` runs them.
 */
async function publish(
  { installer }: Deployment,
  declarations: ResourceDeclarations,
  adoption: AdoptionApproval = NO_ADOPTIONS,
): Promise<ReturnType<typeof summary>> {
  const plan = await installer.plan(declarations, signal);
  installer.assertInstallable(plan, adoption);
  await installer.assertGrants(plan, signal);
  await installer.install(plan, signal);
  await installer.activate(plan, signal);
  await installer.release(plan, signal);
  await installer.converge(plan, signal);
  return summary(plan);
}

async function comment(table: string): Promise<string | null> {
  const [row] = await sql.query<{ comment: string }>(
    'SELECT comment FROM system.tables WHERE database = currentDatabase() AND name = {table:String}',
    { table },
    signal,
  );
  return row?.comment ?? null;
}

async function columns(table: string): Promise<string[]> {
  const rows = await sql.query<{ name: string }>(
    'SELECT name FROM system.columns WHERE database = currentDatabase() AND table = {table:String} ORDER BY position',
    { table },
    signal,
  );
  return rows.map(({ name }) => name);
}

describe('the publication of a managed table', () => {
  it('creates the table with the owner comment and plans nothing on the second publication', async () => {
    const a = deployment();
    const first = await publish(a, a.declarations(events()));
    const second = await publish(a, a.declarations(events()));
    expect({ first, second, comment: await comment(a.table), commands: a.commands.length }).toEqual(
      {
        first: {
          ...NOTHING,
          steps: [`Create the table ${a.qualified}, owned by the deployment "${a.name}"`],
          changes: ['create table'],
        },
        second: NOTHING,
        comment: tableOwnerComment(a.name),
        commands: 1,
      },
    );
  });

  it('adds a column and an index and changes the retention, a default, and a comment', async () => {
    const a = deployment();
    await publish(a, a.declarations(events()));
    const next = events({
      columns: {
        t: { type: 'DateTime', codec: 'Delta, ZSTD' },
        service: { type: 'LowCardinality(String)', default: "'unknown'", comment: 'Service' },
        body: { type: 'String', codec: 'ZSTD(1)' },
        severity: { type: 'UInt8', default: '0' },
      },
      retention: { column: 't', keep: '30d' },
      indexes: {
        idx_body: { expression: 'lower(body)', type: 'tokenbf_v1(1024, 2, 0)' },
        idx_severity: { expression: 'severity', type: 'minmax', granularity: 2 },
      },
    });
    const changed = await publish(a, a.declarations(next));
    const settled = await publish(a, a.declarations(next));
    expect({ changed, settled, columns: await columns(a.table) }).toEqual({
      changed: {
        ...NOTHING,
        steps: [
          `Add the column "severity" UInt8 to ${a.qualified}`,
          `Change the default of "service" on ${a.qualified} from \`''\` to \`'unknown'\``,
          `Set the comment of "service" on ${a.qualified}`,
          `Add the index idx_severity to ${a.qualified}, for parts written from now on`,
          `Change the retention of ${a.qualified} from \`toDateTime(t) + toIntervalDay(7)\` to \`toDateTime(t) + toIntervalDay(30)\``,
        ],
        changes: ['update table'],
      },
      settled: NOTHING,
      columns: ['t', 'service', 'body', 'severity'],
    });
  });

  it('adds a column after the added columns its default reads', async () => {
    const a = deployment();
    const base: TableDeclaration = {
      managed: true,
      columns: { t: { type: 'DateTime' }, service: { type: 'String' } },
      engine: { merge_tree: {} },
      order_by: ['t'],
    };
    // `label` reads `region` through `zone`, and both are declared after it.
    const wider: TableDeclaration['columns'] = {
      ...base.columns,
      label: { type: 'String', default: "concat(service, '-', zone)" },
      host: { type: 'String' },
      zone: { type: 'String', default: "concat(region, '-a')" },
      region: { type: 'String', default: "'eu'" },
    };
    const created = deployment();
    const [, , altered, settled] = [
      await publish(created, created.declarations({ ...base, columns: wider })),
      await publish(a, a.declarations(base)),
      await publish(a, a.declarations({ ...base, columns: wider })),
      await publish(a, a.declarations({ ...base, columns: wider })),
    ];
    expect({
      steps: altered.steps,
      settled,
      altered: await columns(a.table),
      created: await columns(created.table),
    }).toEqual({
      steps: [
        `Add the column "region" String to ${a.qualified}`,
        `Add the column "zone" String to ${a.qualified}`,
        `Add the column "label" String to ${a.qualified}`,
        `Add the column "host" String to ${a.qualified}`,
      ],
      settled: NOTHING,
      altered: ['t', 'service', 'region', 'zone', 'label', 'host'],
      created: ['t', 'service', 'label', 'host', 'zone', 'region'],
    });
  });

  it('sets a default after the defaults of the columns it reads, and refuses a cycle with a default the table keeps', async () => {
    const number = (value?: string) => ({
      type: 'UInt32',
      ...(value === undefined ? {} : { default: value }),
    });
    const table = (columns: TableDeclaration['columns']): TableDeclaration => ({
      managed: true,
      columns: { t: { type: 'DateTime' }, ...columns },
      engine: { merge_tree: {} },
      order_by: ['t'],
    });
    // Setting `b` before `a` leaves `a` reading `b` and `b` reading `a`.
    const swapped = deployment();
    await publish(swapped, swapped.declarations(table({ b: number('0'), a: number('b + 1') })));
    const swap = table({ b: number('a + 1'), a: number('0') });
    // `b` reads `c` through `a`, whose default the second entry omits.
    const kept = deployment();
    await publish(
      kept,
      kept.declarations(table({ b: number('0'), c: number('b'), a: number('c + 1') })),
    );
    const through = table({ b: number('a + 1'), c: number('0'), a: number() });
    expect({
      swapped: (await publish(swapped, swapped.declarations(swap))).steps,
      swappedSettled: await publish(swapped, swapped.declarations(swap)),
      kept: (await publish(kept, kept.declarations(through))).steps,
      keptSettled: await publish(kept, kept.declarations(through)),
      cycle: (
        await kept.installer.planTables(
          [kept.declared(table({ b: number('a + 1'), c: number('b + 1'), a: number() }))],
          signal,
        )
      ).refusals.map(({ reason }) => reason),
    }).toEqual({
      swapped: [
        `Change the default of "a" on ${swapped.qualified} from \`b + 1\` to \`0\``,
        `Change the default of "b" on ${swapped.qualified} from \`0\` to \`a + 1\``,
      ],
      swappedSettled: NOTHING,
      kept: [
        `Change the default of "c" on ${kept.qualified} from \`b\` to \`0\``,
        `Change the default of "b" on ${kept.qualified} from \`0\` to \`a + 1\``,
      ],
      keptSettled: NOTHING,
      cycle: [
        'the declared defaults form a cycle with the defaults the table has: "b" reads "a", "a" reads "c", and "c" reads "b". ClickHouse does not set such a default.',
      ],
    });
  });

  it('refuses defaults that read each other, for a created and for an altered table, and a default that reads a qualified name', async () => {
    const a = deployment();
    const base: TableDeclaration = {
      managed: true,
      columns: { t: { type: 'DateTime' } },
      engine: { merge_tree: {} },
      order_by: ['t'],
    };
    const cyclic: TableDeclaration = {
      ...base,
      columns: {
        ...base.columns,
        low: { type: 'UInt8', default: 'high - 1' },
        high: { type: 'UInt8', default: 'low + 1' },
        own: { type: 'UInt8', default: 'own + 1' },
      },
    };
    const qualified: TableDeclaration = {
      ...base,
      columns: { ...base.columns, copy: { type: 'DateTime', default: 'events.t' } },
    };
    const refusals = async (declaration: TableDeclaration) =>
      (await a.installer.planTables([a.declared(declaration)], signal)).refusals.map(
        ({ reason }) => reason,
      );
    const created = await refusals(cyclic);
    await publish(a, a.declarations(base));
    const reason =
      'the column defaults form a cycle: "low" reads "high" and "high" reads "low". ClickHouse does not accept such defaults.';
    expect({
      created,
      altered: await refusals(cyclic),
      qualified: await refusals(qualified),
    }).toEqual({
      created: [reason],
      altered: [reason],
      qualified: [
        'the default `events.t` of column "copy" reads a qualified name, a subquery, `*`, or a named window.',
      ],
    });
  });

  it('types a column entry on a table that the same plan creates', async () => {
    const a = deployment();
    const view = '@frames/events#events';
    const lower: DeclaredResource = {
      name: `${FILE}#service_lower`,
      table: view,
      async: false,
      frameId: '@frames/events',
      resource: { column: { expression: 'lower(service)' } },
    };
    const binding = {
      table: a.table,
      timestamp: q.cached.syntax.expression('t'),
      scalars: new Map(),
    };
    const declarations: ResourceDeclarations = {
      tables: new Map([[a.table, [lower]]]),
      views: new Map([
        [view, resourceTableOf(binding.table, parameterizedRelationOf('events', binding))],
      ]),
      errors: new Map(),
      tableDeclarations: [a.declared(events())],
    };
    const first = await publish(a, declarations);
    const second = await publish(a, declarations);
    const stored = (await columns(a.table)).filter((name) => name.startsWith('__nm_'));
    expect({
      create: first.steps[0],
      changes: first.changes,
      refusals: first.refusals,
      stored: stored.length,
      second,
    }).toEqual({
      create: `Create the table ${a.qualified}, owned by the deployment "${a.name}"`,
      changes: ['create table', 'create column'],
      refusals: [],
      stored: 1,
      second: NOTHING,
    });
  });
});

describe('several entries of one table', () => {
  it('refuses two managed entries, a missing database, and an unmanaged entry of a missing column that no entry adds', async () => {
    const a = deployment();
    const copy = (table: TableDeclaration): PublishedTable => ({
      resource: `${FILE}#copy`,
      name: a.table,
      table,
    });
    const refusals = async (declared: readonly PublishedTable[]) =>
      (await a.installer.planTables(declared, signal)).refusals.map(
        ({ resource, reason }) => `${resource}: ${reason}`,
      );
    const both = await refusals([a.declared(events()), copy(events())]);
    const elsewhere = await refusals([a.declared(events({ database: `${a.name}_missing` }))]);
    await publish(a, a.declarations(events()));
    const reader: TableDeclaration = { managed: false, columns: { severity: { type: 'UInt8' } } };
    const wider = events({ columns: { ...events().columns, severity: { type: 'UInt8' } } });
    const pending = await a.installer.planTables([a.declared(wider), copy(reader)], signal);
    expect({
      both,
      elsewhere,
      alone: await refusals([a.declared(events()), copy(reader)]),
      pending: {
        refusals: pending.refusals,
        steps: pending.tables.flatMap(({ steps }) =>
          steps.map((step) => summarizeStep(step).description),
        ),
      },
    }).toEqual({
      both: [
        `${FILE}#events: ${FILE}#copy also manages the table. Set \`managed: false\` on every declaration of the table but one.`,
        `${FILE}#copy: ${FILE}#events also manages the table. Set \`managed: false\` on every declaration of the table but one.`,
      ],
      elsewhere: [
        `${FILE}#events: the database "${a.name}_missing" does not exist. Create it, or declare the table in another database.`,
      ],
      alone: [`${FILE}#copy: the table has no column "severity".`],
      pending: {
        refusals: [],
        steps: [`Add the column "severity" UInt8 to ${a.qualified}`],
      },
    });
  });

  it('reports a column as undeclared only when no entry of the table declares it', async () => {
    const a = deployment();
    const reader = (columns: TableDeclaration['columns']): PublishedTable => ({
      resource: `${FILE}#reader`,
      name: a.table,
      table: { managed: false, columns },
    });
    const notices = async (declared: readonly PublishedTable[]) =>
      (await a.installer.planTables(declared, signal)).notices.map(
        ({ resource, message }) => `${resource}: ${message}`,
      );
    await publish(a, a.declarations(events()));
    const body = { body: { type: 'String' } };
    const service = { service: { type: 'LowCardinality(String)' } };
    const before = {
      alone: await notices([reader(body)]),
      beside: await notices([a.declared(events()), reader(body)]),
      partial: await notices([a.declared({ managed: false, columns: service }), reader(body)]),
    };
    // The column that a `column` entry for `lower(service)` adds.
    await sql.command(
      `ALTER TABLE ${a.table} ADD COLUMN __nm_0a1b2c3d LowCardinality(String) MATERIALIZED lower(service)`,
      signal,
    );
    expect({ ...before, stored: await notices([a.declared(events())]) }).toEqual({
      alone: [`${FILE}#reader: the table has 2 columns that no entry declares: "t", "service".`],
      beside: [],
      partial: [
        `${FILE}#events: the table has a column that no entry declares: "t".`,
        `${FILE}#reader: the table has a column that no entry declares: "t".`,
      ],
      stored: [],
    });
  });
});

describe('entries of a table that the same plan creates or alters', () => {
  it('compares an unmanaged entry with the columns the table has after the plan', async () => {
    const a = deployment();
    // The managed entry omits `database`, and the unmanaged entry names the connection's database.
    const reader = (columns: TableDeclaration['columns']): PublishedTable => ({
      resource: `${FILE}#copy`,
      name: a.table,
      table: { managed: false, database: current, columns },
    });
    const refusals = async (managed: TableDeclaration, columns: TableDeclaration['columns']) =>
      (await a.installer.planTables([a.declared(managed), reader(columns)], signal)).refusals.map(
        ({ resource, reason }) => `${resource}: ${reason}`,
      );
    const compared = async (managed: TableDeclaration, added: string) => ({
      declared: await refusals(managed, { [added]: { type: 'UInt8' }, body: { type: 'String' } }),
      missing: await refusals(managed, { missing: { type: 'String' } }),
      retyped: await refusals(managed, { [added]: { type: 'UInt16' } }),
    });
    const wider = events({ columns: { ...events().columns, severity: { type: 'UInt8' } } });
    const created = await compared(wider, 'severity');
    await publish(a, a.declarations(events()));
    const altered = await compared(wider, 'severity');
    const refused = {
      declared: [],
      missing: [`${FILE}#copy: the table has no column "missing".`],
      retyped: [
        `${FILE}#copy: column "severity" has the type \`UInt8\`, and the entry declares \`UInt16\`. Publication does not change a column type.`,
      ],
    };
    expect({ created, altered }).toEqual({ created: refused, altered: refused });
  });

  it('refuses a column entry that reads a column the created table does not have', async () => {
    const a = deployment();
    const view = '@frames/events#events';
    const column = (name: string, expression: string): DeclaredResource => ({
      name: `${FILE}#${name}`,
      table: view,
      async: false,
      frameId: '@frames/events',
      resource: { column: { expression } },
    });
    const binding = {
      table: a.table,
      timestamp: q.cached.syntax.expression('t'),
      scalars: new Map(),
    };
    const plan = await a.installer.plan(
      {
        tables: new Map([
          [a.table, [column('lower', 'lower(service)'), column('missing', 'lower(missing)')]],
        ]),
        views: new Map([
          [view, resourceTableOf(binding.table, parameterizedRelationOf('events', binding))],
        ]),
        errors: new Map(),
        tableDeclarations: [a.declared(events())],
      },
      signal,
    );
    expect(plan.refusals.map(({ resource, reason }) => `${resource}: ${reason}`)).toEqual([
      `${FILE}#missing: the table has no column "missing"`,
    ]);
  });
});

describe('table ownership', () => {
  it('requires approval to adopt a table without an owner, and compares an unmanaged entry without a write', async () => {
    const a = deployment();
    await sql.command(
      `CREATE TABLE ${a.table} (t DateTime, service LowCardinality(String)) ENGINE = MergeTree ORDER BY t`,
      signal,
    );
    const plan = await a.installer.plan(a.declarations(events()), signal);
    const unmanaged = await publish(
      a,
      a.declarations({
        managed: false,
        columns: { t: { type: 'DateTime' }, service: { type: 'LowCardinality(String)' } },
      }),
    );
    const approvals: AdoptionApproval[] = [{ all: {} }, { tables: new Set([a.qualified]) }];
    expect({
      adoptions: plan.adoptions.map(({ table }) => table),
      first: summary(plan).steps[0],
      error: (() => {
        try {
          a.installer.assertInstallable(plan, NO_ADOPTIONS);
          return null;
        } catch (error) {
          return TableAdoptionRequiredError.is(error) ? error.tables : error;
        }
      })(),
      approved: approvals.map((approval) => a.installer.assertInstallable(plan, approval)),
      unmanaged,
      commands: a.commands,
    }).toEqual({
      adoptions: [a.qualified],
      first: `Record the deployment "${a.name}" as the owner of ${a.qualified}`,
      error: [a.qualified],
      approved: [undefined, undefined],
      unmanaged: NOTHING,
      commands: [],
    });
  });

  it('refuses a managed entry of a table that another deployment owns', async () => {
    const a = deployment();
    const b = a.other();
    await publish(a, a.declarations(events()));
    const plan = await b.installer.plan(b.declarations(events()), signal);
    const unmanaged = await publish(b, b.declarations(events({ managed: false })));
    await expect(b.installer.install(plan, signal)).rejects.toSatisfy(TableOwnershipError.is);
    expect({
      ownership: plan.refusals.map(({ ownership }) => ownership),
      unmanaged,
      commands: b.commands,
      comment: await comment(a.table),
    }).toEqual({
      ownership: [{ owner: a.name }],
      unmanaged: NOTHING,
      commands: [],
      comment: tableOwnerComment(a.name),
    });
  });

  it('releases a table whose entry is unmanaged, disabled, or removed, and changes nothing else', async () => {
    const released = async (declaration: TableDeclaration | null) => {
      const a = deployment();
      await publish(a, a.declarations(events()));
      const release = await publish(a, a.declarations(declaration));
      const after = await publish(a, a.declarations(declaration));
      return {
        release: { ...release, releases: release.releases.map((table) => table === a.qualified) },
        after,
        comment: await comment(a.table),
        columns: await columns(a.table),
      };
    };
    const expected = {
      release: { ...NOTHING, releases: [true] },
      after: NOTHING,
      comment: '',
      columns: ['t', 'service', 'body'],
    };
    expect({
      unmanaged: await released(events({ managed: false })),
      // A disabled or removed entry is absent from the enabled declarations.
      removed: await released(null),
    }).toEqual({ unmanaged: expected, removed: expected });
  });

  it('adopts a table without an owner and brings it to the entry in one publication', async () => {
    const a = deployment();
    await sql.command(
      `CREATE TABLE ${a.table} (t DateTime CODEC(Delta, ZSTD), service LowCardinality(String), body String CODEC(ZSTD(1)))
       ENGINE = MergeTree PARTITION BY toDate(t) ORDER BY (service, toStartOfHour(t))
       SETTINGS index_granularity = 4096, ttl_only_drop_parts = 1 COMMENT 'Application logs'`,
      signal,
    );
    const published = await publish(a, a.declarations(events()), { all: {} });
    const adopted = await comment(a.table);
    const settled = await publish(a, a.declarations(events()));
    const steps = [
      `Record the deployment "${a.name}" as the owner of ${a.qualified}`,
      `Set the default of "service" on ${a.qualified} to \`''\``,
      `Set the comment of "service" on ${a.qualified}`,
      `Add the index idx_body to ${a.qualified}, for parts written from now on`,
      `Set the retention of ${a.qualified} to \`toDateTime(t) + toIntervalDay(7)\``,
    ];
    expect({ adopted, published, settled }).toEqual({
      adopted: tableOwnerComment(a.name),
      published: {
        ...NOTHING,
        steps,
        changes: ['update table'],
        adoptions: [
          { table: a.qualified, resource: `${FILE}#events`, replacedComment: 'Application logs' },
        ],
      },
      settled: NOTHING,
    });
  });

  it('keeps a default, a comment, a TTL clause, and a partition key that the managed entry omits', async () => {
    const a = deployment();
    await sql.command(
      `CREATE TABLE ${a.table} (t DateTime, service LowCardinality(String) DEFAULT 'unknown' COMMENT 'Service')
       ENGINE = MergeTree PARTITION BY toDate(t) ORDER BY (service, t)
       TTL toDateTime(t) + toIntervalDay(if(service = 'audit', 30, 7))`,
      signal,
    );
    const sparse = events({
      columns: { t: { type: 'DateTime' }, service: { type: 'LowCardinality(String)' } },
      order_by: ['service', 't'],
      partition_by: undefined,
      retention: undefined,
      indexes: undefined,
      settings: undefined,
    });
    const published = await publish(a, a.declarations(sparse), { all: {} });
    const [table] = await sql.query<{ engine_full: string }>(
      'SELECT engine_full FROM system.tables WHERE database = currentDatabase() AND name = {table:String}',
      { table: a.table },
      signal,
    );
    const [service] = await sql.query<{ default_expression: string; comment: string }>(
      "SELECT default_expression, comment FROM system.columns WHERE database = currentDatabase() AND table = {table:String} AND name = 'service'",
      { table: a.table },
      signal,
    );
    expect({
      published,
      ttl: table?.engine_full.includes("toIntervalDay(if(service = 'audit', 30, 7))"),
      service,
    }).toEqual({
      published: {
        ...NOTHING,
        steps: [`Record the deployment "${a.name}" as the owner of ${a.qualified}`],
        changes: ['update table'],
        adoptions: [{ table: a.qualified, resource: `${FILE}#events`, replacedComment: null }],
      },
      ttl: true,
      service: { default_expression: "'unknown'", comment: 'Service' },
    });
  });

  it('adopts only an existing table without an owner that publication accepts', async () => {
    const a = deployment();
    const b = a.other();
    const planned = async (run: Deployment, declaration: TableDeclaration) => {
      const plan = await run.installer.plan(run.declarations(declaration), signal);
      return {
        adoptions: plan.adoptions.map(({ table }) => table),
        refusals: plan.refusals.map(({ reason }) => reason),
      };
    };
    const missing = await planned(a, events());
    await publish(a, a.declarations(events()));
    const owned = await planned(b, events());
    const own = await planned(a, events());
    await publish(a, a.declarations(null));
    const unmanaged = await planned(b, events({ managed: false }));
    const refused = await planned(
      b,
      events({ columns: { t: { type: 'DateTime64(9)' }, service: { type: 'String' } } }),
    );
    expect({
      missing: missing.adoptions,
      owned: owned.adoptions,
      own: own.adoptions,
      unmanaged: unmanaged.adoptions,
      refused,
      commands: b.commands,
    }).toEqual({
      missing: [],
      owned: [],
      own: [],
      unmanaged: [],
      refused: {
        adoptions: [],
        refusals: [
          'column "t" has the type `DateTime`, and the entry declares `DateTime64(9)`. Publication does not change a column type.',
          'column "service" has the type `LowCardinality(String)`, and the entry declares `String`. Publication does not change a column type.',
        ],
      },
      commands: [],
    });
  });
});
