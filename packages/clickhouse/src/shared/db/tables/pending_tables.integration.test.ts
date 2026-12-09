import { lastValueFrom } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TableDeclaration } from '@noemata/db/resources/table_declaration.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import { resourceChecksOf } from '@noemata/frames/shared/db/resources/check_resources.ts';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { q } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { CLICKHOUSE_COMPILER } from '../../testing/clickhouse_compiler_driver.ts';
import {
  createTestClient,
  createTestConnection,
  createTestDispatch,
} from '../../testing/test_client.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';
import { clickhouseSQLDriver } from '../clickhouse_sql_driver.ts';
import { createClickHouseDBEngine } from '../create_clickhouse_db_runtime.ts';
import { refusalError } from '../resources/resource_install_errors.ts';
import { NO_RESOURCE_LEDGER } from '../resources/resource_ledger_store.ts';
import { clickhouseResourceSQL, type ResourceSQL } from '../resources/resource_sql.ts';
import { planDeclaredTables, type DeclaredTablesPlan } from './table_plan.ts';

const logger = new ServerLoggerProvider({ level: 'error' }).get();
const TABLES = '@frames/events/tables.resources.json';
const READER_TABLES = '@frames/reader/tables.resources.json';
/** The start of each day that the stored rows are from, in epoch milliseconds. */
const JAN_1 = Date.UTC(2026, 0, 1);
const JAN_2 = Date.UTC(2026, 0, 2);

let client: ClickHouseClientLike;
let sql: ResourceSQL;
/** The test connection's database. */
let current: string;
const created: string[] = [];
const lifetime = new AbortController();
const signal = lifetime.signal;

beforeAll(async () => {
  client = createTestClient();
  sql = clickhouseResourceSQL(client);
  [{ database: current }] = (await sql.query<{ database: string }>(
    'SELECT currentDatabase() AS database',
    {},
    signal,
  )) as [{ database: string }];
});

afterAll(async () => {
  for (const table of created) {
    await client.command({ query: `DROP TABLE IF EXISTS ${table}` });
  }
  lifetime.abort();
  await client.close();
});

/** A managed `events` entry with `columns` after the columns every case declares. */
function events(columns: TableDeclaration['columns'] = {}): TableDeclaration {
  return {
    managed: true,
    columns: {
      t: { type: "DateTime('UTC')" },
      service: { type: 'LowCardinality(String)' },
      ...columns,
    },
    engine: { merge_tree: {} },
    order_by: ['service', 't'],
  };
}

/**
 * A checkout of one deployment: the `events` frame, whose tables read the
 * physical table `table`, and the resources file that declares the table
 * and stores `lower(service)` as a column of the view table `events`.
 */
interface Checkout {
  /** The physical table, without its database. */
  table: string;
  /** `table` with the connection's database. */
  qualified: string;
  deployment: string;
  /**
   * The store over the frame and a resources file that declares `table` as
   * `declaration`. With `reader`, the store also holds the `reader` frame,
   * whose table `readings` reads `table` and whose resources file declares
   * `table` as `reader`.
   */
  store(declaration: TableDeclaration, reader?: TableDeclaration): Promise<FrameStore>;
}

function checkout(): Checkout {
  const prefix = uniqueTestPrefix('pending');
  const table = `${prefix}_events`;
  created.push(table);
  const deployment = `${prefix}_a`;
  const frame: FrameDefinition = {
    view: {
      tables: {
        events: { table: { from: table, timestamp: 't', with: { Service: 'upper(service)' } } },
        // An alias named after its table, whose CTE selects from the table of the same name.
        [table]: { table: {} },
      },
    },
  };
  return {
    table,
    qualified: `${current}.${table}`,
    deployment,
    store: async (declaration, reader) => {
      const resources: ResourcesFileDefinition = {
        resources: {
          events: { enabled: true, table: { ...declaration, name: table } },
          service_lower: {
            enabled: true,
            column: { table: 'events', expression: 'lower(service)' },
          },
        },
      };
      const readerFrame: FrameDefinition = {
        view: { tables: { readings: { table: { from: table } } } },
      };
      const fixture = await createFrameFixture({
        '@frames/events/index.frame.json': frame,
        [TABLES]: resources,
        ...(reader === undefined
          ? {}
          : {
              '@frames/reader/index.frame.json': readerFrame,
              [READER_TABLES]: {
                resources: { events: { enabled: true, table: { ...reader, name: table } } },
              },
            }),
      });
      return fixture.store({
        dialect: clickhouseSQLDriver.viewDialect,
        resources: resourceChecksOf(clickhouseSQLDriver, deployment),
      });
    },
  };
}

/** Compares the enabled `table` entries of `store` with the catalog, as `noemata test` does. */
async function compare(store: FrameStore, deployment: string): Promise<DeclaredTablesPlan> {
  const { tableDeclarations } = await store.resourceDeclarations();
  return planDeclaredTables({
    sql,
    declarations: tableDeclarations,
    deployment,
    database: current,
    signal,
  });
}

/** Runs the statements that publication runs for the tables of `plan`. */
async function publish(plan: DeclaredTablesPlan): Promise<void> {
  for (const { steps } of plan.tables) {
    for (const step of steps) {
      // Every step of a declared table is one statement.
      if ('metadata' in step) {
        await sql.command(step.metadata.sql, signal);
      }
    }
  }
}

/** An engine that reads with `readonly = 1`, as the engine of `noemata test` does. */
function engine(): DBEngine {
  return createClickHouseDBEngine({
    inMemory: null,
    cache: null,
    querySettings: null,
    requestTimeoutSeconds: null,
    readOnlyLevel: 1,
    clusterName: 'default',
    dispatch: createTestDispatch(client),
    connection: createTestConnection(),
    logger,
    deployment: 'noemata',
    ledger: NO_RESOURCE_LEDGER,
  });
}

async function instanceOf(store: FrameStore, frame = 'events'): Promise<ViewInstanceNode> {
  const { invocation } = await store.resolveRouteView({ frame: { id: frame, query: {} } });
  return new ViewInstanceNode(invocation, null, TEST_NODE_HOST);
}

/** The rows of `text` against the frame `frame` of `store`, read through a new engine. */
async function rows(
  store: FrameStore,
  text: string,
  frame = 'events',
): Promise<Record<string, unknown>[]> {
  const db = engine();
  const instance = await db.discover(await instanceOf(store, frame));
  const plan = db.plan(
    db.compileStatement(instance, clickhouseDialect.parseOrThrow(q.uncached, text)),
    { closed: true },
  );
  return (await lastValueFrom(db.execute(plan))).toRecords();
}

/** The column types that ClickHouse gives the result of `text` against the `events` frame of `store`. */
async function types(store: FrameStore, text: string): Promise<Record<string, string>> {
  const compiled = CLICKHOUSE_COMPILER.compile(
    await instanceOf(store),
    clickhouseDialect.parseOrThrow(q.uncached, text),
  );
  const described = await engine().query<{ name: string; type: string }>(
    clickhouseSQLDriver.lookups.describe(renderCompiledQuery(compiled, clickhouseDialect)),
    { kind: 'schema', signal },
  );
  return Object.fromEntries(described.map(({ name, type }) => [name, type]));
}

/** The pending tables of `plan` as plain objects, by entry and by table. */
function serializePending({ pending }: DeclaredTablesPlan) {
  const serialize = (table: DeclaredTablesPlan['pending']['tables'][number]['pending']) =>
    'created' in table ? 'created' : Object.fromEntries(table.added.columns);
  return {
    entries: Object.fromEntries(
      [...pending.entries].map(([entry, table]) => [entry, serialize(table)]),
    ),
    tables: Object.fromEntries(
      pending.tables.map(({ table, pending }) => [table, serialize(pending)]),
    ),
  };
}

describe('the reads of a table that the next publication creates', () => {
  it('return no rows with the declared column types, as the created table does', async () => {
    const a = checkout();
    const declaration = events({ attempts: { type: 'UInt32', default: '1' } });
    const store = await a.store(declaration);
    const plan = await compare(store, a.deployment);
    const pending = store.withPendingTables(plan.pending.entries);
    const read = async (from: FrameStore) => ({
      star: await rows(from, 'SELECT * FROM events'),
      count: await rows(from, 'SELECT count() AS n FROM events'),
      alias: await rows(from, `SELECT service FROM ${a.table}`),
      // The expression of the `column` entry `service_lower`.
      column: await rows(from, 'SELECT lower(service) AS service FROM events'),
      types: await types(from, 'SELECT * FROM events'),
    });
    const before = await read(pending);
    await publish(plan);
    expect({
      pending: serializePending(plan),
      refusals: plan.refusals,
      before,
      after: await read(store),
    }).toEqual({
      pending: {
        entries: { [`${TABLES}#events`]: 'created' },
        tables: { [a.qualified]: 'created' },
      },
      refusals: [],
      before: {
        star: [],
        count: [{ n: 0n }],
        alias: [],
        column: [],
        types: {
          t: "DateTime('UTC')",
          service: 'LowCardinality(String)',
          attempts: 'UInt32',
          Service: 'LowCardinality(String)',
        },
      },
      after: before,
    });
    pending.dispose();
    store.dispose();
  });

  it('fail for an entry that is not managed, which publication reports as a notice', async () => {
    const a = checkout();
    const store = await a.store({ ...events(), managed: false });
    const plan = await compare(store, a.deployment);
    expect({
      pending: serializePending(plan),
      refusals: plan.refusals,
      notices: plan.notices.map(({ message }) => message),
      read: await rows(store, 'SELECT count() AS n FROM events').then(
        () => 'rows',
        (error: unknown) => (error as Error).message.includes(a.table),
      ),
    }).toEqual({
      pending: { entries: {}, tables: {} },
      refusals: [],
      notices: [
        'the table does not exist, or the account holds no grant on it. Queries that read it fail until it exists.',
      ],
      read: true,
    });
    store.dispose();
  });
});

describe('the reads of a column that the next publication adds', () => {
  /** The table of `a` with two rows, as the publication of the entry without added columns leaves it. */
  async function published(a: Checkout): Promise<void> {
    const store = await a.store(events());
    await publish(await compare(store, a.deployment));
    store.dispose();
    await client.insert({
      table: a.table,
      format: 'JSONEachRow',
      values: [
        { t: '2026-01-01 00:00:00', service: 'web' },
        { t: '2026-01-02 00:00:00', service: 'api' },
      ],
    });
  }

  /** The columns that the second publication adds: with a default, without one, and with a default over another column. */
  const ADDED: TableDeclaration['columns'] = {
    region: { type: 'LowCardinality(String)', default: "'eu'" },
    attempts: { type: 'UInt32' },
    note: { type: 'Nullable(String)' },
    day: { type: 'Date', default: 'toDate(t)' },
    label: { type: 'String', default: "concat(service, '-', region)" },
  };

  it('return the declared default, or the default value of the type, as the rows do after the `ADD COLUMN`', async () => {
    const a = checkout();
    await published(a);
    const store = await a.store(events(ADDED));
    const plan = await compare(store, a.deployment);
    const pending = store.withPendingTables(plan.pending.entries);
    const read = async (from: FrameStore) => ({
      star: await rows(from, 'SELECT * FROM events ORDER BY service'),
      named: await rows(from, "SELECT region, day FROM events WHERE label = 'web-eu'"),
      grouped: await rows(
        from,
        'SELECT region, count() AS n, sum(attempts) AS attempts FROM events GROUP BY region',
      ),
      alias: await rows(from, `SELECT service, label FROM ${a.table} ORDER BY service`),
      // The expression of the `column` entry `service_lower`, beside an added column.
      column: await rows(
        from,
        'SELECT lower(service) AS service, note FROM events ORDER BY service',
      ),
      types: await types(from, 'SELECT * FROM events'),
    });
    const before = await read(pending);
    await publish(plan);
    expect({
      pending: serializePending(plan),
      refusals: plan.refusals,
      before,
      after: await read(store),
    }).toEqual({
      pending: {
        entries: {
          [`${TABLES}#events`]: {
            region: { type: 'LowCardinality(String)', default: "'eu'" },
            attempts: { type: 'UInt32', default: null },
            note: { type: 'Nullable(String)', default: null },
            day: { type: 'Date', default: 'toDate(t)' },
            label: { type: 'String', default: "concat(service, '-', region)" },
          },
        },
        tables: {
          [a.qualified]: {
            region: { type: 'LowCardinality(String)', default: "'eu'" },
            attempts: { type: 'UInt32', default: null },
            note: { type: 'Nullable(String)', default: null },
            day: { type: 'Date', default: 'toDate(t)' },
            label: { type: 'String', default: "concat(service, '-', region)" },
          },
        },
      },
      refusals: [],
      before: {
        star: [
          {
            t: JAN_2 / 1000,
            service: 'api',
            region: 'eu',
            attempts: 0,
            note: null,
            day: JAN_2,
            label: 'api-eu',
            Service: 'API',
          },
          {
            t: JAN_1 / 1000,
            service: 'web',
            region: 'eu',
            attempts: 0,
            note: null,
            day: JAN_1,
            label: 'web-eu',
            Service: 'WEB',
          },
        ],
        named: [{ region: 'eu', day: JAN_1 }],
        grouped: [{ region: 'eu', n: 2n, attempts: 0n }],
        alias: [
          { service: 'api', label: 'api-eu' },
          { service: 'web', label: 'web-eu' },
        ],
        column: [
          { service: 'api', note: null },
          { service: 'web', note: null },
        ],
        types: {
          t: "DateTime('UTC')",
          service: 'LowCardinality(String)',
          region: 'LowCardinality(String)',
          attempts: 'UInt32',
          note: 'Nullable(String)',
          day: 'Date',
          label: 'String',
          Service: 'LowCardinality(String)',
        },
      },
      after: before,
    });
    pending.dispose();
    store.dispose();
  });

  it('return the default of the managed entry through an entry of another frame that is not managed', async () => {
    const a = checkout();
    await published(a);
    const reader: TableDeclaration = {
      managed: false,
      columns: {
        service: { type: 'LowCardinality(String)' },
        region: { type: 'LowCardinality(String)' },
      },
    };
    const store = await a.store(events(ADDED), reader);
    const plan = await compare(store, a.deployment);
    const pending = store.withPendingTables(plan.pending.entries);
    const read = (from: FrameStore) =>
      rows(from, 'SELECT service, region FROM readings ORDER BY service', 'reader');
    const before = await read(pending);
    await publish(plan);
    expect({
      reader: serializePending(plan).entries[`${READER_TABLES}#events`],
      refusals: plan.refusals,
      before,
      after: await read(store),
    }).toEqual({
      reader: { region: { type: 'LowCardinality(String)', default: "'eu'" } },
      refusals: [],
      before: [
        { service: 'api', region: 'eu' },
        { service: 'web', region: 'eu' },
      ],
      after: before,
    });
    pending.dispose();
    store.dispose();
  });

  it('return a default that reads an added column the entry does not declare', async () => {
    const a = checkout();
    await published(a);
    const reader: TableDeclaration = {
      managed: false,
      columns: { service: { type: 'LowCardinality(String)' }, label: { type: 'String' } },
    };
    const store = await a.store(events(ADDED), reader);
    const plan = await compare(store, a.deployment);
    const pending = store.withPendingTables(plan.pending.entries);
    const read = (from: FrameStore) =>
      rows(from, 'SELECT * FROM readings ORDER BY service', 'reader');
    const before = await read(pending);
    await publish(plan);
    expect({
      reader: serializePending(plan).entries[`${READER_TABLES}#events`],
      refusals: plan.refusals,
      before,
      after: await read(store),
    }).toEqual({
      // `region` is kept for the default of `label`; the entry does not declare it, and `*` does not select it.
      reader: {
        region: { type: 'LowCardinality(String)', default: "'eu'" },
        label: { type: 'String', default: "concat(service, '-', region)" },
      },
      refusals: [],
      before: [
        { service: 'api', label: 'api-eu' },
        { service: 'web', label: 'web-eu' },
      ],
      after: before,
    });
    pending.dispose();
    store.dispose();
  });

  it('return no rows through an entry that is not managed, for a table that the managed entry creates', async () => {
    const a = checkout();
    const reader: TableDeclaration = {
      managed: false,
      columns: { service: { type: 'LowCardinality(String)' } },
    };
    const store = await a.store(events(), reader);
    const plan = await compare(store, a.deployment);
    const pending = store.withPendingTables(plan.pending.entries);
    const read = (from: FrameStore) => rows(from, 'SELECT service FROM readings', 'reader');
    const before = await read(pending);
    await publish(plan);
    expect({
      reader: serializePending(plan).entries[`${READER_TABLES}#events`],
      refusals: plan.refusals,
      notices: plan.notices,
      before,
      after: await read(store),
    }).toEqual({ reader: 'created', refusals: [], notices: [], before: [], after: [] });
    pending.dispose();
    store.dispose();
  });

  it('are refused for an entry that is not managed, with the message of publication', async () => {
    const a = checkout();
    await published(a);
    const store = await a.store({ ...events(ADDED), managed: false });
    const plan = await compare(store, a.deployment);
    expect({
      pending: serializePending(plan),
      message: refusalError(plan.refusals)?.message,
    }).toEqual({
      pending: { entries: {}, tables: {} },
      message:
        'The declared resources cannot be installed: ' +
        ['region', 'attempts', 'note', 'day', 'label']
          .map(
            (column) => `${TABLES}#events on ${a.qualified}: the table has no column "${column}".`,
          )
          .join('; '),
    });
    store.dispose();
  });
});
