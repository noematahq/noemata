import { describe, expect, it, vi } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { definitionKey } from '@noemata/frames/shared/db/resources/definition_keys.ts';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import type { DBQuery } from '@noemata/frames/shared/db/db_driver.ts';
import type { QueryOptions } from '@noemata/frames/shared/db/query_options.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import type {
  InstalledRollupDefinition,
  ResourceOwner,
  StoredColumnOwner,
} from '@noemata/db/resources/installed_resources.ts';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { serializeResources } from '../testing/serialize_resources.ts';
import { memoryResourceLedger } from '../testing/memory_resource_ledger.ts';
import { discoverClickHouseResources, engineCatalogRead } from './clickhouse_discover.ts';
import type {
  AcceleratorKind,
  LedgerAccelerator,
  LedgerDefinition,
  LedgerRollup,
  MaterializedResourceBase,
} from './resources/resource_ledger.ts';
import {
  NO_RESOURCE_LEDGER,
  type ResourceLedgerReader,
} from './resources/resource_ledger_store.ts';

const logger = new ServerLoggerProvider({ level: 'error' }).get();

/** What the catalog lists for one table. */
interface Catalog {
  /** The table's columns; a column without a `default_kind` is `MATERIALIZED`. */
  columns?: { name: string; type: string; default_kind?: string; default_expression: string }[];
  indexes?: { name: string; type: string; type_full: string; expr: string }[];
  projections?: { name: string; query: string }[];
  /** The type `DESCRIBE` gives each stored column's expression, by column name; `String` otherwise. */
  expressionTypes?: Record<string, string>;
  /** Whether the `DESCRIBE` of the stored expressions rejects. */
  describeFails?: boolean;
  /** The rollup targets in the table's database. */
  rollupTables?: string[];
}

/** The connection database the fake catalog resolves bare table names in. */
const CURRENT_DATABASE = 'default';

/** Rows the catalog query returns for the table `table` in `database`. */
function catalogRows(database: string, table: string, catalog: Catalog) {
  const owner = { database, table, current: CURRENT_DATABASE };
  const rows = [
    ...(catalog.columns ?? []).map((column) => ({
      kind: 'column',
      name: column.name,
      type: column.type,
      detail: column.default_kind ?? 'MATERIALIZED',
      expression: column.default_expression,
    })),
    ...(catalog.indexes ?? []).map((index) => ({
      kind: 'index',
      name: index.name,
      type: index.type,
      detail: index.type_full,
      expression: index.expr,
    })),
    ...(catalog.projections ?? []).map((projection) => ({
      kind: 'projection',
      name: projection.name,
      type: '',
      detail: '',
      expression: projection.query,
    })),
  ].map((row) => ({ ...row, ...owner }));
  return [
    ...rows,
    ...(catalog.rollupTables ?? []).map((name) => ({
      kind: 'rollup',
      name,
      type: '',
      detail: '',
      expression: '',
      ...owner,
      table: '',
    })),
  ];
}

/**
 * One table of a catalog query's filter: the placeholder of its database, which
 * is absent for a table of the connection database, and the placeholder of its name.
 */
const SCOPE = /database = (?:currentDatabase\(\)|\{(\w+):String\}) AND table = \{(\w+):String\}/g;

/** Answers catalog queries from the supplied fixtures. */
function queryWith(catalogs: Record<string, Catalog>) {
  const query = vi.fn(async (fragment: QueryFragment, _options: QueryOptions) => {
    const { sql, parameters } = toFragmentObject(fragment);
    if (sql.startsWith('DESCRIBE')) {
      const [, from] = /FROM (\S+)\)$/.exec(sql)!;
      if (catalogs[from!]?.describeFails === true) {
        throw new Error('DESCRIBE failed');
      }
      const types = catalogs[from!]?.expressionTypes ?? {};
      return [...sql.matchAll(/AS (__nm_expression_\d+)/g)].map(([, alias]) => {
        const column = catalogs[from!]?.columns?.find(
          (candidate) =>
            candidate.default_kind === undefined &&
            sql.includes(
              `${clickhouseDialect.render(clickhouseDialect.parseExpressionOrRaw(q.uncached, candidate.default_expression)).sql} AS ${alias}`,
            ),
        );
        return { name: alias, type: types[column!.name] ?? 'String' };
      });
    }
    if (sql.includes('FROM system.columns')) {
      const scopes = new Map<string, { database: string; table: string }>();
      for (const [, databaseName, tableName] of sql.matchAll(SCOPE)) {
        const table = parameters![tableName!] as string;
        const database =
          databaseName === undefined ? CURRENT_DATABASE : (parameters![databaseName] as string);
        scopes.set(`${database}.${table}`, { database, table });
      }
      return [...scopes.values()].flatMap(({ database, table }) => {
        const catalog = catalogs[table];
        if (catalog === undefined) {
          throw new Error(`no such table: ${table}`);
        }
        return catalogRows(database, table, catalog);
      });
    }
    throw new Error(`unexpected lookup: ${sql}`);
  });
  return query as unknown as DBQuery & typeof query;
}

async function discover(
  table: string,
  query: DBQuery,
  ledger: ResourceLedgerReader = NO_RESOURCE_LEDGER,
) {
  const [resources] = await discoverMany([table], query, ledger);
  return resources!;
}

function discoverMany(
  tables: readonly string[],
  query: DBQuery,
  ledger: ResourceLedgerReader = NO_RESOURCE_LEDGER,
) {
  return discoverClickHouseResources({
    tables,
    read: engineCatalogRead(query),
    logger,
    deployment: 'noemata',
    ledger,
    signal: new AbortController().signal,
  });
}

function textIndex(name: string, expr: string) {
  return { name, type: 'text', type_full: "text(tokenizer = 'array')", expr };
}

const OTEL_LOGS: Catalog = {
  columns: [
    ...['ResourceAttributes', 'LogAttributes'].map((name) => ({
      name,
      type: 'Map(LowCardinality(String), String)',
      default_kind: '',
      default_expression: '',
    })),
    {
      name: 'ServiceName',
      type: 'LowCardinality(String)',
      default_kind: '',
      default_expression: '',
    },
    {
      name: '__otel_materialized_k8s.pod.name',
      type: 'LowCardinality(String)',
      default_expression: "ResourceAttributes['k8s.pod.name']",
    },
    {
      name: '__nm_service_version',
      type: 'LowCardinality(String)',
      default_expression: "ResourceAttributes['service.version']",
    },
  ],
  indexes: [
    textIndex('idx_log_attr_key', 'mapKeys(LogAttributes)'),
    textIndex('idx_lower_body', 'lower(Body)'),
    { name: 'idx_duration', type: 'minmax', type_full: 'minmax', expr: 'Duration' },
  ],
  projections: [
    {
      name: 'proj_service_time',
      query: 'SELECT * ORDER BY ServiceName, Timestamp',
    },
    {
      name: 'proj_dropdowns',
      query:
        "SELECT ServiceName, ResourceAttributes['service.namespace'] AS ServiceNamespace, Timestamp ORDER BY Timestamp",
    },
  ],
};

/** An accelerator of `otel_logs` the ledger records, created at 1 and materialized at 2. */
function recordedAccelerator(
  kind: AcceleratorKind,
  name: string,
  overrides: Partial<
    Pick<MaterializedResourceBase, 'frameId' | 'retiredAtMs' | 'retainUntilMs' | 'materializedAtMs'>
  > = {},
): LedgerAccelerator {
  const base = {
    source: 'otel_logs',
    name,
    declaration: `@frames/acceleration/otel.resources.json#${name}`,
    frameId: 'services',
    createdAtMs: 1,
    retiredAtMs: null,
    retainUntilMs: null,
    materializedAtMs: 2,
    ...overrides,
  };
  if (kind === 'projection') {
    return { projection: { ...base, orderBy: ['Timestamp'], columns: 'all' } };
  }
  const expression = {
    ...base,
    expression: 'Duration',
    type: kind === 'index' ? 'minmax' : 'UInt64',
  };
  return kind === 'index' ? { index: expression } : { column: expression };
}

/** A stored column whose expression is not a map subscript, so its type needs a `DESCRIBE`. */
const CODE_LENGTH = {
  name: '__nm_code_length',
  type: 'UInt64',
  default_expression: "length(LogAttributes['code'])",
};

describe('discoverClickHouseResources', () => {
  it('discovers physical column names, stored columns, indexes, projections, and text-indexed columns', async () => {
    const resources = await discover('otel_logs', queryWith({ otel_logs: OTEL_LOGS }));
    expect(serializeResources(resources)).toEqual({
      columns: {
        __nm_service_version: {
          expression: "ResourceAttributes['service.version']",
          type: 'LowCardinality(String)',
          exact: true,
          substitutable: true,
        },
        '__otel_materialized_k8s.pod.name': {
          expression: "ResourceAttributes['k8s.pod.name']",
          type: 'LowCardinality(String)',
          exact: true,
          substitutable: true,
        },
      },
      indexes: {
        idx_duration: { expression: 'Duration', type: 'minmax' },
        idx_log_attr_key: {
          expression: 'mapKeys(LogAttributes)',
          type: "text(tokenizer = 'array')",
        },
        idx_lower_body: { expression: 'lower(Body)', type: "text(tokenizer = 'array')" },
      },
      projections: {
        proj_dropdowns: {
          columns: ['ResourceAttributes', 'ServiceName', 'Timestamp'],
          order_by: ['Timestamp'],
        },
        proj_service_time: { columns: 'all', order_by: ['ServiceName', 'Timestamp'] },
      },
      rollups: 0,
      unnarrowable: ['Body', 'LogAttributes'],
      physicalColumns: [
        'LogAttributes',
        'ResourceAttributes',
        'ServiceName',
        '__nm_service_version',
        '__otel_materialized_k8s.pod.name',
      ],
    });
  });

  it('matches a stored column by definition regardless of expression spelling', async () => {
    const { columns } = await discover('otel_logs', queryWith({ otel_logs: OTEL_LOGS }));
    const spellings = [
      "ResourceAttributes['k8s.pod.name']",
      "arrayElement(ResourceAttributes, 'k8s.pod.name')",
      "(ResourceAttributes)['k8s.pod.name']",
    ];
    expect(
      spellings.map(
        (spelling) =>
          columns.get(
            definitionKey(
              clickhouseDialect.parseExpressionOrThrow(q.uncached, spelling),
              clickhouseDialect,
            ),
          )?.name,
      ),
    ).toEqual([
      '__otel_materialized_k8s.pod.name',
      '__otel_materialized_k8s.pod.name',
      '__otel_materialized_k8s.pod.name',
    ]);
  });

  it('prefers an active stored column over a retired column for the same expression', async () => {
    const retired = (name: string) =>
      recordedAccelerator('column', name, { retiredAtMs: 2, retainUntilMs: 3 });
    const ledger = memoryResourceLedger(
      new Map([
        ['otel_logs', { resources: [retired('__nm_pod'), retired('__nm_service_version')] }],
      ]),
    );
    const { columns } = await discover(
      'otel_logs',
      queryWith({
        otel_logs: {
          columns: [
            {
              name: '__nm_pod',
              type: 'LowCardinality(String)',
              default_expression: "ResourceAttributes['k8s.pod.name']",
            },
            ...OTEL_LOGS.columns!,
          ],
        },
      }),
      ledger,
    );
    expect(
      Object.fromEntries([...columns.values()].map(({ name, retired }) => [name, retired])),
    ).toEqual({ '__otel_materialized_k8s.pod.name': false, __nm_service_version: true });
  });

  it('reads ledger ownership and materialization state for accelerators', async () => {
    const ledger = memoryResourceLedger(
      new Map([
        [
          'otel_logs',
          {
            resources: [
              recordedAccelerator('column', '__nm_service_version'),
              recordedAccelerator('index', 'idx_duration', {
                frameId: '@opentelemetry/views/logs',
                materializedAtMs: null,
              }),
              recordedAccelerator('projection', 'proj_dropdowns'),
            ],
          },
        ],
      ]),
    );
    const { columns, indexes, projections } = await discover(
      'otel_logs',
      queryWith({ otel_logs: OTEL_LOGS }),
      ledger,
    );
    type Owned = {
      name: string;
      owner: ResourceOwner | StoredColumnOwner | null;
      materialized: boolean;
    };
    const owners = (objects: Iterable<Owned>) =>
      Object.fromEntries(
        [...objects].map(({ name, owner, materialized }) => [
          name,
          {
            owner:
              owner !== null && 'expression' in owner
                ? { ...owner, expression: clickhouseDialect.render(owner.expression).sql }
                : owner,
            materialized,
          },
        ]),
      );
    expect({
      columns: owners(columns.values()),
      indexes: owners(indexes),
      projections: owners(projections),
    }).toEqual({
      columns: {
        '__otel_materialized_k8s.pod.name': { owner: null, materialized: true },
        __nm_service_version: {
          owner: {
            declaration: '@frames/acceleration/otel.resources.json#__nm_service_version',
            frame_id: 'services',
            expression: 'Duration',
          },
          materialized: true,
        },
      },
      indexes: {
        idx_log_attr_key: { owner: null, materialized: true },
        idx_lower_body: { owner: null, materialized: true },
        idx_duration: {
          owner: {
            declaration: '@frames/acceleration/otel.resources.json#idx_duration',
            frame_id: '@opentelemetry/views/logs',
          },
          materialized: false,
        },
      },
      projections: {
        proj_service_time: { owner: null, materialized: true },
        proj_dropdowns: {
          owner: {
            declaration: '@frames/acceleration/otel.resources.json#proj_dropdowns',
            frame_id: 'services',
          },
          materialized: true,
        },
      },
    });
  });

  it('marks a stored column unsubstitutable when its value can differ from the expression evaluated by a query', async () => {
    const drifting = [
      { name: 'ingested_at', type: 'DateTime', default_expression: 'now()' },
      { name: 'hour', type: 'DateTime', default_expression: 'toStartOfHour(Timestamp)' },
      { name: 'utc_hour', type: 'DateTime', default_expression: "toStartOfHour(Timestamp, 'UTC')" },
    ];
    const { columns } = await discover(
      'otel_logs',
      queryWith({ otel_logs: { columns: [...OTEL_LOGS.columns!, ...drifting] } }),
    );
    expect(
      Object.fromEntries(
        [...columns.values()]
          .filter(({ name }) => drifting.some((column) => column.name === name))
          .map((column) => [column.name, column.substitutable]),
      ),
    ).toEqual({ ingested_at: false, hour: false, utc_hour: true });
  });

  it('reads the branch of a type-preserving conditional column and marks volatile expressions unsubstitutable', async () => {
    const { columns } = await discover(
      'otel_logs',
      queryWith({
        otel_logs: {
          columns: [
            ...OTEL_LOGS.columns!,
            {
              name: 'scoped_user',
              type: 'LowCardinality(String)',
              default_expression: "if(ServiceName = 'claude-code', LogAttributes['user.id'], '')",
            },
            {
              name: 'nullable_user',
              type: 'Nullable(String)',
              default_expression: "if(ServiceName = 'claude-code', LogAttributes['user.id'], NULL)",
            },
            {
              name: 'volatile_user',
              type: 'String',
              default_expression: "concat(LogAttributes['user.id'], toString(rand()))",
            },
            {
              name: 'session_user',
              type: 'String',
              default_expression:
                "concat(LogAttributes['user.id'], toString(toHour(toDateTime(LogAttributes['timestamp']))))",
            },
            {
              name: 'zoned_user',
              type: 'String',
              default_expression:
                "concat(LogAttributes['user.id'], toString(toHour(toDateTime(LogAttributes['timestamp'], 'UTC'), 'UTC')))",
            },
          ],
          expressionTypes: { nullable_user: 'Nullable(String)' },
        },
      }),
    );
    const result = Object.fromEntries(
      [...columns.values()]
        .filter((column) => column.name.endsWith('_user'))
        .map((column) => [
          column.name,
          {
            exact: column.exact,
            substitutable: column.substitutable,
            scoped:
              column.scoped === null
                ? null
                : {
                    condition: clickhouseDialect.render(column.scoped.condition).sql,
                    expression: clickhouseDialect.render(column.scoped.expression).sql,
                  },
          },
        ]),
    );
    expect(result).toEqual({
      scoped_user: {
        exact: true,
        substitutable: true,
        scoped: {
          condition: "ServiceName = 'claude-code'",
          expression: "LogAttributes['user.id']",
        },
      },
      nullable_user: { exact: true, substitutable: true, scoped: null },
      volatile_user: { exact: true, substitutable: false, scoped: null },
      session_user: { exact: true, substitutable: false, scoped: null },
      zoned_user: { exact: true, substitutable: true, scoped: null },
    });
  });

  it('marks stored columns inexact when their types convert or cannot be read', async () => {
    const code = {
      name: '__nm_code',
      type: 'UInt64',
      default_expression: "LogAttributes['code']",
    };
    const exactness = async (catalog: Catalog) => {
      const { columns } = await discover('otel_logs', queryWith({ otel_logs: catalog }));
      return Object.fromEntries([...columns.values()].map((column) => [column.name, column.exact]));
    };
    expect({
      converting: await exactness({
        columns: [...OTEL_LOGS.columns!, code, CODE_LENGTH],
        expressionTypes: { __nm_code_length: 'UInt64' },
      }),
      // An inexact column over the pod subscript does not replace the exporter's exact one.
      shadowed: await exactness({
        columns: [
          ...OTEL_LOGS.columns!,
          {
            ...code,
            name: '__nm_pod_number',
            default_expression: "ResourceAttributes['k8s.pod.name']",
          },
        ],
      }),
      // A subscript's type comes from its map, so only the `DESCRIBE`d column is inexact.
      unreadable: await exactness({
        columns: [...OTEL_LOGS.columns!, CODE_LENGTH],
        expressionTypes: { __nm_code_length: 'UInt64' },
        describeFails: true,
      }),
    }).toEqual({
      converting: {
        '__otel_materialized_k8s.pod.name': true,
        __nm_service_version: true,
        __nm_code: false,
        __nm_code_length: true,
      },
      shadowed: { '__otel_materialized_k8s.pod.name': true, __nm_service_version: true },
      unreadable: {
        '__otel_materialized_k8s.pod.name': true,
        __nm_service_version: true,
        __nm_code_length: false,
      },
    });
  });

  it('uses one catalog query for map subscripts and describes other stored columns', async () => {
    const statements = async (query: ReturnType<typeof queryWith>) => {
      await discover('otel_logs', query);
      return query.mock.calls.map(([fragment]) =>
        toFragmentObject(fragment).sql.startsWith('DESCRIBE') ? 'describe' : 'catalog',
      );
    };
    expect({
      subscripts: await statements(queryWith({ otel_logs: OTEL_LOGS })),
      described: await statements(
        queryWith({ otel_logs: { columns: [...OTEL_LOGS.columns!, CODE_LENGTH] } }),
      ),
    }).toEqual({ subscripts: ['catalog'], described: ['catalog', 'describe'] });
  });

  it('leaves out an entry whose expression cannot be read and keeps the rest', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const resources = await discover(
      'otel_logs',
      queryWith({
        otel_logs: {
          columns: [
            ...OTEL_LOGS.columns!,
            {
              name: 'broken',
              type: 'String',
              default_expression: "ResourceAttributes['k8s",
            },
          ],
          indexes: [textIndex('idx_broken', "LogAttributes['k"), textIndex('idx_body', 'Body')],
          projections: [{ name: 'proj_broken', query: "SELECT m['k ORDER BY a" }],
        },
      }),
    );
    const serialized = serializeResources(resources);
    expect({
      columns: Object.keys(serialized.columns),
      indexes: Object.keys(serialized.indexes),
      projections: Object.keys(serialized.projections),
      unnarrowable: serialized.unnarrowable,
    }).toEqual({
      columns: ['__nm_service_version', '__otel_materialized_k8s.pod.name'],
      indexes: ['idx_body'],
      projections: [],
      unnarrowable: ['Body'],
    });
    expect(warn.mock.calls.map(([message]) => message)).toEqual([
      `[resources] Unreadable column expression "broken" on "otel_logs": ResourceAttributes['k8s`,
      `[resources] Unreadable index expression "idx_broken" on "otel_logs": LogAttributes['k`,
      `[resources] Unreadable projection "proj_broken" on "otel_logs": SELECT m['k ORDER BY a`,
    ]);
    warn.mockRestore();
  });

  it('reads a qualified name in its own database, and a bare one in the connection database', async () => {
    const query = queryWith({ query_log: {}, otel_logs: {} });

    await discover('system.query_log', query);
    await discover('otel_logs', query);

    const [qualified, bare] = query.mock.calls.map(([fragment]) => toFragmentObject(fragment));
    // The catalog query filters three system tables by the scope, and each use takes a position.
    expect([qualified!.parameters, bare!.parameters]).toEqual([
      {
        qp0: 'system',
        qp1: 'query_log',
        qp2: 'system',
        qp3: 'query_log',
        qp4: 'system',
        qp5: 'query_log',
      },
      { qp0: 'otel_logs', qp1: 'otel_logs', qp2: 'otel_logs' },
    ]);
    expect(qualified!.sql).toContain('database = {qp0:String}');
    expect(qualified!.sql).not.toContain('database = currentDatabase()');
    expect(bare!.sql).toContain('database = currentDatabase()');
  });

  it('discovers several tables with one catalog query and one ledger read, each with its own resources', async () => {
    const query = queryWith({
      otel_logs: { indexes: [textIndex('idx_body', 'Body')], rollupTables: ['logs_rollup'] },
      query_log: { indexes: [textIndex('idx_query', 'query')] },
    });
    const ledger = memoryResourceLedger();
    const read = vi.spyOn(ledger, 'read');
    const [logs, queries] = await discoverMany(['otel_logs', 'system.query_log'], query, ledger);
    expect({
      catalog: query.mock.calls.length,
      ledger: read.mock.calls.map(([tables]) => tables),
      logs: serializeResources(logs!).unnarrowable,
      queries: serializeResources(queries!).unnarrowable,
    }).toEqual({
      catalog: 1,
      ledger: [['otel_logs', 'system.query_log']],
      logs: ['Body'],
      queries: ['query'],
    });
  });

  /** A rollup's recorded definitions as the ledger stores them. */
  const RECORDED: LedgerDefinition = {
    timestamp: 'Timestamp',
    dimensions: [{ name: 'pod', sql: "ResourceAttributes['k8s.pod.name']" }],
    where: ["ServiceName != ''"],
    states: [
      {
        name: 'Errors__0',
        sql: "sumSimpleStateIf(toUInt64(1), StatusCode = 'Error')",
        merge: '{"simple":"sum"}',
      },
    ],
  };

  /** `definition` rendered back to SQL. */
  const recordedSQL = (definition: InstalledRollupDefinition): LedgerDefinition => {
    const sql = (node: QueryExpressionNode) => clickhouseDialect.render(node).sql;
    return {
      timestamp: sql(definition.timestamp),
      dimensions: definition.dimensions.map(({ name, definition: stored }) => ({
        name,
        sql: sql(stored),
      })),
      where: definition.where.map(sql),
      states: definition.states.map(({ name, definition: state, merge }) => ({
        name,
        sql: sql(state),
        merge,
      })),
    };
  };

  it('discovers existing rollup targets and reports readiness and covered range', async () => {
    const entry = (
      object: string,
      state: LedgerRollup['state'],
      overrides: Partial<LedgerRollup>,
    ): LedgerRollup => ({
      // The installer records rollups by their target, qualified with its database.
      name: `${CURRENT_DATABASE}.${object}`,
      source: 'otel_traces',
      declaration: `@frames/a.resources.json#${object}`,
      frameId: 'services',
      hash: `${object}0123456789`,
      state,
      cutoverMs: 1000,
      covered: null,
      shape: {
        grainMs: 60_000,
        dimensions: [{ name: 'pod', sql: "ResourceAttributes['k8s.pod.name']" }],
        measures: ['Errors', 'Requests'],
        from: object === 'filling' ? 'ready0123456789' : null,
        stable: `noemata_rollup_spans_${object}`,
        materializedView: `${object}_mv`,
        retentionMs: null,
        definition: RECORDED,
      },
      createdAtMs: 1,
      readyAtMs: null,
      retiredAtMs: null,
      retainUntilMs: null,
      ...overrides,
    });
    const ledger = memoryResourceLedger(
      new Map([
        [
          'otel_traces',
          {
            resources: [
              entry('creating', 'creating', { cutoverMs: null }),
              entry('dropped', 'ready', { covered: { fromMs: 0, toMs: 1000 }, readyAtMs: 2 }),
              entry('filling', 'backfilling', { covered: { fromMs: 400, toMs: 1000 } }),
              entry('ready', 'ready', { covered: { fromMs: 0, toMs: 1000 }, readyAtMs: 2 }),
              entry('retired', 'retired', {
                covered: { fromMs: 0, toMs: 1000 },
                readyAtMs: 2,
                retiredAtMs: 3,
                retainUntilMs: 4,
              }),
              // A rollup whose recorded definition does not parse is left out.
              entry('unreadable', 'ready', {
                covered: { fromMs: 0, toMs: 1000 },
                readyAtMs: 2,
                shape: {
                  ...entry('unreadable', 'ready', {}).shape,
                  definition: { ...RECORDED, where: ["StatusCode = 'Error"] },
                },
              }),
            ].map((rollup) => ({ rollup })),
          },
        ],
      ]),
    );
    const { rollups } = await discover(
      'otel_traces',
      queryWith({
        otel_traces: { rollupTables: ['creating', 'filling', 'ready', 'retired', 'unreadable'] },
      }),
      ledger,
    );
    expect(
      rollups.map(({ dimensions, measures, definition, nullableColumns, ...rollup }) => ({
        ...rollup,
        nullableColumns: [...nullableColumns].sort(),
        dimensions: dimensions.map(
          (dimension) =>
            `${dimension.name} = ${clickhouseDialect.render(dimension.expression).sql}`,
        ),
        measures: [...measures],
        definition: recordedSQL(definition),
      })),
    ).toEqual(
      [
        ['creating', null, false, false],
        ['filling', 400, false, false],
        ['ready', 0, true, false],
        ['retired', 0, true, true],
      ].map(([object, fromMs, ready, retired]) => ({
        table: `${CURRENT_DATABASE}.${object}`,
        name: `noemata_rollup_spans_${object}`,
        hash: `${object}0123456789`.slice(0, 8),
        grainMs: 60_000,
        nullableColumns: [],
        dimensions: ["pod = ResourceAttributes['k8s.pod.name']"],
        measures: ['Errors', 'Requests'],
        from: object === 'filling' ? 'ready012' : null,
        ready,
        retired,
        covered: fromMs === null ? null : { fromMs, toMs: Number.POSITIVE_INFINITY },
        retentionMs: null,
        definition: RECORDED,
        owner: { declaration: `@frames/a.resources.json#${object}`, frame_id: 'services' },
      })),
    );
  });

  it("matches ledger entries to the rollup targets in the table's database, for a bare and a qualified name", async () => {
    const ready = (object: string): LedgerRollup => ({
      name: object,
      source: 'otel_traces',
      declaration: `@frames/a.resources.json#${object}`,
      frameId: 'services',
      hash: '0123456789abcdef',
      state: 'ready',
      cutoverMs: 1000,
      covered: { fromMs: 0, toMs: 1000 },
      shape: {
        grainMs: 60_000,
        dimensions: [],
        measures: ['Requests'],
        from: null,
        stable: 'noemata_rollup_spans',
        materializedView: `${object}_mv`,
        retentionMs: null,
        definition: { timestamp: 'Timestamp', dimensions: [], where: [], states: [] },
      },
      createdAtMs: 1,
      readyAtMs: 2,
      retiredAtMs: null,
      retainUntilMs: null,
    });
    const rollups = [
      ready(`${CURRENT_DATABASE}.rollup_here`),
      ready('otel.rollup_there'),
      ready('rollup_unqualified'),
    ];
    const ledger = memoryResourceLedger(
      new Map([
        ['otel_traces', { resources: rollups.map((rollup) => ({ rollup })) }],
        ['otel.otel_traces', { resources: rollups.map((rollup) => ({ rollup })) }],
      ]),
    );
    const catalog = {
      otel_traces: { rollupTables: ['rollup_here', 'rollup_there', 'rollup_unqualified'] },
    };
    const found = async (table: string) =>
      (await discover(table, queryWith(catalog), ledger)).rollups.map(({ table }) => table);
    expect({
      bare: await found('otel_traces'),
      qualified: await found('otel.otel_traces'),
    }).toEqual({
      bare: [`${CURRENT_DATABASE}.rollup_here`],
      qualified: ['otel.rollup_there'],
    });
  });

  it('rejects when a lookup fails, so the engine leaves the table unknown', async () => {
    await expect(discover('missing', queryWith({}))).rejects.toThrow(/no such table/);
  });

  it('asks for the schema kind under its own lifetime and timeout', async () => {
    const query = queryWith({ otel_logs: {} });
    await discover('otel_logs', query);

    for (const [, options] of query.mock.calls) {
      expect(options.kind).toBe('schema');
      expect(options.signal.aborted).toBe(false);
      expect(options.timeout).toEqual({ ms: 2000, onTimeout: 'reject' });
    }
  });
});
