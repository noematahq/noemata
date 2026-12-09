import { describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type {
  InstalledColumn,
  InstalledResources,
} from '@noemata/db/resources/installed_resources.ts';
import { NO_INSTALLED_RESOURCES } from '@noemata/db/resources/installed_resources.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import { q, type QuerySelectNode } from '@noemata/sql/query_node.ts';
import { testColumnKey, testReadsColumn } from '../../testing/column_key.ts';
import { TEST_COMPILER_DRIVER } from '../../testing/compile_view.ts';
import { createFrameFixture } from '../../testing/frame_fixture.ts';
import { TEST_NODE_HOST } from '../../testing/test_node_host.ts';
import { passThroughViewDialect } from '../../testing/test_view_dialect.ts';
import { ViewInstanceNode } from '../../view/model/view_instance_node.ts';
import {
  bindMockStatement,
  createPreparingMockDBEngine,
} from '../../blocks/nodes/testing/create_mock_db_runtime.ts';
import { CLOSED_PLAN, compiledPlan } from '../compiled_plan.ts';
import { EnginePlan } from '../engine_plan.ts';
import { ExecutionRegions } from '../execution_regions.ts';
import { decodeResourceUses } from '../resource_uses_attribute.ts';
import type { DBQueryContext } from '../frame_runtime.ts';
import { InstanceStatement } from '../instance_statement.ts';
import { ViewCompiler } from '../view_compiler.ts';
import { definitionKey } from './definition_keys.ts';
import { InstalledResourcesNode } from './installed_resources_node.ts';
import { StoredColumnTables } from './stored_column_tables.ts';

const FILE = '@frames/services/acceleration.resources.json';
const ROUTE = "SpanAttributes['http.route']";

/** A frame whose `spans` table has the scalars `with` and the predicate `where`. */
function frame(with_: Record<string, string>, where?: string): FrameDefinition {
  return {
    view: {
      tables: {
        spans: {
          table: {
            from: 'otel_traces',
            timestamp: 'Timestamp',
            with: with_,
            ...(where !== undefined ? { where } : {}),
          },
        },
        errors: { table: { from: 'spans', where: 'StatusCode = 2' } },
      },
    },
  };
}

const SPANS = frame({ Route: ROUTE, Calls: `countIf(${ROUTE} != '')` });

/** A resources file that declares a column of each expression in `columns`, by entry key. */
function declared(columns: Record<string, string>): ResourcesFileDefinition {
  return {
    resources: Object.fromEntries(
      Object.entries(columns).map(([key, expression]) => [
        key,
        { enabled: true, column: { table: 'spans', expression } },
      ]),
    ),
  };
}

/**
 * An installed column of `expression` named `__nm_<key>`, which the
 * declaration `key` of {@link FILE} owns and records with the same expression.
 */
function column(
  key: string,
  expression: string,
  fields: Partial<InstalledColumn> = {},
): InstalledColumn {
  const node = clickhouseDialect.parseExpressionOrThrow(q.uncached, expression);
  return {
    name: `__nm_${key}`,
    expression: node,
    type: 'LowCardinality(String)',
    exact: true,
    substitutable: true,
    scoped: null,
    retired: false,
    owner: { declaration: `${FILE}#${key}`, frame_id: 'services', expression: node },
    materialized: true,
    ...fields,
  };
}

/**
 * A discovery node that holds `columns`, each filed under the definition key
 * of its expression, and the columns `unnarrowable` names as unnarrowable.
 */
function installed(...columns: InstalledColumn[]): InstalledResourcesNode {
  return installedWith(columns, []);
}

function installedWith(
  columns: readonly InstalledColumn[],
  unnarrowable: readonly string[],
): InstalledResourcesNode {
  const resources: InstalledResources = {
    ...NO_INSTALLED_RESOURCES,
    columns: new Map(
      columns.map((entry) => [definitionKey(entry.expression, clickhouseDialect), entry]),
    ),
    unnarrowable: new Set(unnarrowable),
  };
  return new InstalledResourcesNode(resources);
}

const WINDOW: DBQueryContext = { timerange: { start: 0, end: 60_000 } };

/** `SELECT <items> FROM <from>` as an instance statement. */
function statement(items: readonly string[], from = 'spans'): InstanceStatement {
  const template = q.template('select', { limit: 'number' }, ({ limit }, tq) =>
    tq.select({
      items: items.map((item) => tq.selectItem(tq.ident(item))),
      from: tq.ident(from),
      fetch: { count: limit },
    }),
  );
  return new InstanceStatement(template.bind({ limit: q.uncached.number(10) }));
}

/** A compiler over a store of the `services` frame and `resources`, whose `otel_traces` discovery returns `current.node`. */
async function fixture(
  view: FrameDefinition,
  resources: ResourcesFileDefinition,
  current: { node: InstalledResourcesNode | undefined },
) {
  const store = (
    await createFrameFixture({
      '@frames/services/index.frame.json': view,
      [FILE]: resources,
    })
  ).store({ dialect: passThroughViewDialect(clickhouseDialect) });
  const { invocation } = await store.resolveRouteView({ frame: { id: 'services', query: {} } });
  const instance = new ViewInstanceNode(invocation, null, TEST_NODE_HOST);
  const compiler = new ViewCompiler(
    { ...TEST_COMPILER_DRIVER, queryDialect: clickhouseDialect },
    (table) => (table === 'otel_traces' ? current.node : undefined),
  );
  /** The SQL text of `SELECT <items> FROM <from>` under a one-minute window. */
  const sql = (items: readonly string[], from = 'spans') =>
    renderCompiledQuery(
      compiler.compileStatement(instance, statement(items, from), WINDOW),
      clickhouseDialect,
    ).sql;
  return { store, instance, compiler, sql };
}

const WINDOW_PREDICATE =
  'Timestamp >= fromUnixTimestamp64Milli({_window_start:Int64}) AND ' +
  'Timestamp < fromUnixTimestamp64Milli({_window_end:Int64})';

/** The CTE of `spans`, with `columns` and `where` after the window predicate, and the outer select of `items`. */
function expected(columns: string, items: string, where = ''): string {
  return (
    `WITH spans AS (SELECT ${columns} FROM otel_traces WHERE ${WINDOW_PREDICATE}${where}) ` +
    `SELECT * FROM (SELECT ${items} FROM spans LIMIT 10)`
  );
}

describe('stored column substitution', () => {
  it('reads the stored column in a scalar, an aggregate and a derived table that name the declared expression', async () => {
    const current = { node: installed(column('route', ROUTE)) };
    const { sql, store } = await fixture(SPANS, declared({ route: ROUTE }), current);
    expect({
      route: sql(['Route']),
      calls: sql(['Calls']),
      errors: sql(['Route'], 'errors'),
    }).toEqual({
      route: expected('Timestamp, __nm_route AS Route, __nm_route AS __nm_route', 'Route'),
      calls:
        "WITH countIf(__nm_route != '') AS Calls, " +
        expected('*, __nm_route AS __nm_route', 'Calls', " AND __nm_route != ''").slice(5),
      errors:
        'WITH errors AS (SELECT StatusCode, Timestamp, __nm_route AS Route, __nm_route AS __nm_route ' +
        `FROM otel_traces WHERE StatusCode = 2 AND (${WINDOW_PREDICATE})) ` +
        'SELECT * FROM (SELECT Route FROM errors LIMIT 10)',
    });
    store.dispose();
  });

  it('reads the stored column of a declared table, and the declared columns where it reads `*`', async () => {
    const current = { node: installed(column('route', ROUTE)) };
    const resources: ResourcesFileDefinition = {
      resources: {
        ...declared({ route: ROUTE }).resources,
        otel_traces: {
          enabled: true,
          table: {
            managed: false,
            columns: {
              Timestamp: { type: 'DateTime64(9)' },
              StatusCode: { type: 'Int32' },
              SpanAttributes: { type: 'Map(String, String)' },
            },
          },
        },
      },
    };
    const { sql, store } = await fixture(SPANS, resources, current);
    expect({ route: sql(['Route']), calls: sql(['Calls']) }).toEqual({
      // The stored column is no declared column, and the query reads it.
      route: expected('Timestamp, __nm_route AS Route, __nm_route AS __nm_route', 'Route'),
      calls:
        "WITH countIf(__nm_route != '') AS Calls, " +
        expected(
          'Timestamp, StatusCode, SpanAttributes, __nm_route AS __nm_route',
          'Calls',
          " AND __nm_route != ''",
        ).slice(5),
    });
    store.dispose();
  });

  it("reads the stored column in the table's predicate", async () => {
    const current = { node: installed(column('route', ROUTE)) };
    const { sql, store } = await fixture(
      frame({ Name: 'SpanName' }, `${ROUTE} != ''`),
      declared({ route: ROUTE }),
      current,
    );
    expect(sql(['Name'])).toBe(
      'WITH spans AS (SELECT SpanName, Timestamp, SpanName AS Name, __nm_route AS __nm_route FROM otel_traces ' +
        `WHERE __nm_route != '' AND (${WINDOW_PREDICATE})) ` +
        'SELECT * FROM (SELECT Name FROM spans LIMIT 10)',
    );
    store.dispose();
  });

  it('reads the map for a column that is retired, inexact or unsubstitutable, or stores another expression', async () => {
    const cases: Record<string, InstalledColumn> = {
      retired: column('route', ROUTE, { retired: true }),
      inexact: column('route', ROUTE, { exact: false }),
      unsubstitutable: column('route', ROUTE, { substitutable: false }),
      other: column('other', "SpanAttributes['http.method']"),
    };
    const current: { node: InstalledResourcesNode | undefined } = { node: undefined };
    const { sql, store } = await fixture(SPANS, declared({ route: ROUTE }), current);
    const compiled = Object.fromEntries(
      Object.entries(cases).map(([name, installedColumn]) => {
        current.node = installed(installedColumn);
        return [name, sql(['Route'])];
      }),
    );
    const map = expected(
      "SpanAttributes, Timestamp, SpanAttributes['http.route'] AS Route",
      'Route',
    );
    expect(compiled).toEqual(Object.fromEntries(Object.keys(cases).map((name) => [name, map])));
    store.dispose();
  });

  it('reads the map for a column that the declaration installed for an earlier expression', async () => {
    const current = { node: installed(column('route', "SpanAttributes['http.method']")) };
    const { sql, store } = await fixture(SPANS, declared({ route: ROUTE }), current);
    expect(sql(['Route'])).toBe(
      expected("SpanAttributes, Timestamp, SpanAttributes['http.route'] AS Route", 'Route'),
    );
    store.dispose();
  });

  it('reads a column of its declaration whose expression the catalog spells differently', async () => {
    const peer = "nullif(SpanAttributes['peer.service'], '')";
    const recorded = column('peer', peer);
    const current = {
      node: installed({
        ...recorded,
        expression: clickhouseDialect.parseExpressionOrThrow(
          q.uncached,
          "nullIf(SpanAttributes['peer.service'], '')",
        ),
      }),
    };
    const { sql, store } = await fixture(frame({ Peer: peer }), declared({ peer }), current);
    expect(sql(['Peer'])).toBe(
      expected('Timestamp, __nm_peer AS Peer, __nm_peer AS __nm_peer', 'Peer'),
    );
    store.dispose();
  });

  it('reads a column that the exporter or another declaration created for a declaration of the same expression', async () => {
    const cases: Record<string, InstalledColumn> = {
      exporter: column('route', ROUTE, { owner: null }),
      other: column('route', ROUTE, {
        owner: {
          declaration: '@frames/hosts/acceleration.resources.json#route',
          frame_id: 'hosts',
          expression: clickhouseDialect.parseExpressionOrThrow(q.uncached, ROUTE),
        },
      }),
    };
    const current: { node: InstalledResourcesNode | undefined } = { node: undefined };
    const { sql, store } = await fixture(SPANS, declared({ route: ROUTE }), current);
    const compiled = Object.fromEntries(
      Object.entries(cases).map(([name, installedColumn]) => {
        current.node = installed(installedColumn);
        return [name, sql(['Route'])];
      }),
    );
    const stored = expected('Timestamp, __nm_route AS Route, __nm_route AS __nm_route', 'Route');
    expect(compiled).toEqual({ exporter: stored, other: stored });
    store.dispose();
  });

  it('does not narrow the scan by a stored column that discovery reports unnarrowable', async () => {
    const current: { node: InstalledResourcesNode | undefined } = { node: undefined };
    const { sql, store } = await fixture(SPANS, declared({ route: ROUTE }), current);
    const calls = (unnarrowable: readonly string[]) => {
      current.node = installedWith([column('route', ROUTE)], unnarrowable);
      return sql(['Calls']);
    };
    expect({ narrowed: calls([]), indexed: calls(['__nm_route']) }).toEqual({
      narrowed:
        "WITH countIf(__nm_route != '') AS Calls, " +
        expected('*, __nm_route AS __nm_route', 'Calls', " AND __nm_route != ''").slice(5),
      indexed:
        "WITH countIf(__nm_route != '') AS Calls, " +
        expected('*, __nm_route AS __nm_route', 'Calls').slice(5),
    });
    store.dispose();
  });

  it('reads the branch of a scoped column only where the declaring table holds its condition', async () => {
    const scoped = `if(ServiceName = 'api', ${ROUTE}, '')`;
    const installedColumn = column('route', scoped, {
      scoped: {
        condition: clickhouseDialect.parseExpressionOrThrow(q.uncached, "ServiceName = 'api'"),
        expression: clickhouseDialect.parseExpressionOrThrow(q.uncached, ROUTE),
      },
    });
    const compiled = async (where: string) => {
      const current = { node: installed(installedColumn) };
      const { sql, store } = await fixture(
        frame({ Route: ROUTE }, where),
        declared({ route: scoped }),
        current,
      );
      const text = sql(['Route']);
      store.dispose();
      return text.includes('__nm_route') ? 'stored' : 'map';
    };
    expect({
      condition: await compiled("ServiceName = 'api' AND Duration > 0"),
      other: await compiled("ServiceName = 'web'"),
    }).toEqual({ condition: 'stored', other: 'map' });
  });

  it('keeps an expression whose names a scalar shadows', async () => {
    const label = "concat(Name, '-', SpanAttributes['x'])";
    const current = { node: installed(column('label', label), column('Route', ROUTE)) };
    const { sql, store } = await fixture(
      frame({ Name: label, Label: label, __nm_Route: ROUTE }),
      declared({ label, Route: ROUTE }),
      current,
    );
    expect({ name: sql(['Name']), label: sql(['Label']) }).toEqual({
      // Inside the body of `Name`, `Name` reads the physical column.
      name: expected(
        "SpanAttributes, Timestamp, concat(Name, '-', SpanAttributes['x']) AS Name",
        'Name',
      ),
      // `__nm_Route` is a scalar of the table, so the column of that name is not read.
      label: expected('Timestamp, __nm_label AS Label, __nm_label AS __nm_label', 'Label'),
    });
    store.dispose();
  });
});

describe('StoredColumnTables', () => {
  /** The specs of `spans` that a compile reading `node` reads, and the stored columns each scalar reads. */
  async function specsOf() {
    const current = { node: installed(column('route', ROUTE)) };
    const { instance, store } = await fixture(SPANS, declared({ route: ROUTE }), current);
    const spans = instance.lowered.relations.get('spans')!;
    const tables = new StoredColumnTables(testColumnKey, testReadsColumn);
    const read = (node: InstalledResourcesNode | undefined) =>
      tables.specs('spans', spans, clickhouseDialect, () => node);
    return { current, read, store, spans };
  }

  it('builds the specs once per discovery node and again for another node', async () => {
    const { current, read, store } = await specsOf();
    const first = read(current.node);
    const again = read(current.node);
    const rediscovered = read(installed(column('route', ROUTE)));
    const empty = read(installed());
    expect({
      again: again === first,
      rediscovered: rediscovered !== first,
      reads: Object.fromEntries(
        [...first.storedColumns!.reads].map(([name, reads]) => [
          name,
          reads.map(({ column: stored, declaration }) => `${stored.name} <- ${declaration.ref}`),
        ]),
      ),
      empty: empty.storedColumns,
    }).toEqual({
      again: true,
      rediscovered: true,
      reads: {
        Route: [`__nm_route <- ${FILE}#route`],
        Calls: [`__nm_route <- ${FILE}#route`],
      },
      empty: null,
    });
    store.dispose();
  });

  it('exposes each joined expression as the internal row scalar of its column', async () => {
    const method = "SpanAttributes['http.method']";
    const current = {
      node: installed(column('route', ROUTE), column('method', method, { retired: true })),
    };
    const { instance, store } = await fixture(SPANS, declared({ route: ROUTE, method }), current);
    const spans = instance.lowered.relations.get('spans')!;
    const { join, scalars } = new StoredColumnTables(testColumnKey, testReadsColumn).specs(
      'spans',
      spans,
      clickhouseDialect,
      () => current.node,
    ).storedColumns!;
    const key = (sql: string) =>
      NodeRead.of(clickhouseDialect.parseExpressionOrThrow(q.uncached, sql)).structuralKey;
    const { levelExpressions } = join;
    expect({
      route: levelExpressions.byKey.get(key(ROUTE)),
      // A retired column joins no expression.
      method: levelExpressions.byKey.get(key(method)),
      kinds: [...levelExpressions.kinds],
      columns: [...join.columns.keys()],
      internal: scalars.get('__nm_route'),
    }).toEqual({
      route: { name: '__nm_route', references: new Set(['SpanAttributes']) },
      method: undefined,
      kinds: ['subscript'],
      columns: ['__nm_route'],
      internal: { body: q.cached.ident('__nm_route'), derived: false, internal: true },
    });
    store.dispose();
  });

  it('serves two declarations of one expression from the column filed under its key', async () => {
    const current = {
      node: installed(
        column('route', ROUTE, {
          owner: {
            declaration: `${FILE}#route_copy`,
            frame_id: 'services',
            expression: clickhouseDialect.parseExpressionOrThrow(q.uncached, ROUTE),
          },
        }),
      ),
    };
    const { instance, store } = await fixture(
      SPANS,
      declared({ route: ROUTE, route_copy: ROUTE }),
      current,
    );
    const spans = instance.lowered.relations.get('spans')!;
    const specs = new StoredColumnTables(testColumnKey, testReadsColumn).specs(
      'spans',
      spans,
      clickhouseDialect,
      () => current.node,
    );
    expect(
      specs
        .storedColumns!.reads.get('Route')!
        .map(({ column: stored, declaration }) => `${stored.name} <- ${declaration.ref}`),
    ).toEqual([`__nm_route <- ${FILE}#route`]);
    store.dispose();
  });

  it('keeps a lambda and a subquery inside a scalar body as they are', async () => {
    const current = { node: installed(column('route', ROUTE)) };
    const { instance, store } = await fixture(
      frame({
        Mapped: `arrayMap(SpanAttributes -> ${ROUTE}, [SpanAttributes])`,
        Seen: `${ROUTE} IN (SELECT ${ROUTE} FROM otel_traces)`,
      }),
      declared({ route: ROUTE }),
      current,
    );
    const spans = instance.lowered.relations.get('spans')!;
    const { scalars } = new StoredColumnTables(testColumnKey, testReadsColumn).specs(
      'spans',
      spans,
      clickhouseDialect,
      () => current.node,
    ).storedColumns!;
    expect(
      Object.fromEntries(
        [...scalars].map(([name, scalar]) => [name, clickhouseDialect.render(scalar.body).sql]),
      ),
    ).toEqual({
      // The subquery reads its own `FROM`, so the substitution leaves it whole.
      Seen: "__nm_route IN (SELECT SpanAttributes['http.route'] FROM otel_traces)",
      // The internal row scalar of the joined column.
      __nm_route: '__nm_route',
    });
    store.dispose();
  });

  it('reads no discovery for a table that reaches no column declaration', async () => {
    const current = { node: installed(column('route', ROUTE)) };
    const { instance, store } = await fixture(SPANS, { resources: {} }, current);
    const spans = instance.lowered.relations.get('spans')!;
    const tables = new StoredColumnTables(testColumnKey, testReadsColumn);
    let reads = 0;
    const specs = tables.specs('spans', spans, clickhouseDialect, () => {
      reads++;
      return current.node;
    });
    expect({ reads, storedColumns: specs.storedColumns }).toEqual({
      reads: 0,
      storedColumns: null,
    });
    store.dispose();
  });

  it('pays one comparison per read of a table whose discovery holds no stored column', async () => {
    const { read, store } = await specsOf();
    const node = installed();
    read(node);
    const runs = 200_000;
    const start = performance.now();
    for (let run = 0; run < runs; run++) {
      read(node);
    }
    const perRead = ((performance.now() - start) / runs) * 1e6;
    // Measured at well under 100 ns per read; the bound allows for a loaded machine.
    expect(perRead).toBeLessThan(2_000);
    store.dispose();
  });
});

/** `sql`, a select over `spans`, as an instance statement that binds its row count. */
function parsedStatement(sql: string): InstanceStatement {
  const parsed = clickhouseDialect.parseOrThrow(q.uncached, sql) as QuerySelectNode;
  const template = q.template('select', { limit: 'number' }, ({ limit }, tq) =>
    tq.select({ ...parsed.body, fetch: { count: limit } }),
  );
  return new InstanceStatement(template.bind({ limit: q.uncached.number(10) }));
}

/** A level that writes the declared expression in each clause and inside `countIf`. */
const THRESHOLD =
  `SELECT ${ROUTE} AS route, countIf(${ROUTE} = '/health') AS health, count() AS n FROM spans ` +
  `WHERE ${ROUTE} != '' GROUP BY route HAVING n >= 20 ORDER BY health DESC`;

/** A frame whose `spans` table reads the route only through levels. */
const NAMES = frame({ Name: 'SpanName' });

describe('levels that write a joined expression', () => {
  it('read the stored column where the level reads the table, and the map without a joined column', async () => {
    const current: { node: InstalledResourcesNode | undefined } = {
      node: installed(column('route', ROUTE)),
    };
    const { compiler, instance, store } = await fixture(NAMES, declared({ route: ROUTE }), current);
    const compile = (sql: string) => {
      const compiled = compiler.compileStatement(instance, parsedStatement(sql), WINDOW);
      return {
        sql: renderCompiledQuery(compiled, clickhouseDialect).sql,
        uses: compiled.resources.uses,
      };
    };
    const stored = compile(THRESHOLD);
    current.node = installed();
    const map = compile(THRESHOLD);
    current.node = installed(column('route', ROUTE, { retired: true }));
    const retired = compile(THRESHOLD);
    expect({ stored, map, retired: retired.sql === map.sql }).toMatchInlineSnapshot(`
      {
        "map": {
          "sql": "WITH spans AS (SELECT * FROM otel_traces WHERE Timestamp >= fromUnixTimestamp64Milli({_window_start:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT SpanAttributes['http.route'] AS route, countIf(SpanAttributes['http.route'] = '/health') AS health, count() AS n FROM spans WHERE SpanAttributes['http.route'] != '' GROUP BY route HAVING n >= 20 ORDER BY health DESC LIMIT 10)",
          "uses": [],
        },
        "retired": true,
        "stored": {
          "sql": "WITH spans AS (SELECT *, __nm_route AS __nm_route FROM otel_traces WHERE Timestamp >= fromUnixTimestamp64Milli({_window_start:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT __nm_route AS route, countIf(__nm_route = '/health') AS health, count() AS n FROM spans WHERE __nm_route != '' GROUP BY route HAVING n >= 20 ORDER BY health DESC LIMIT 10)",
          "uses": [
            {
              "stored_column": {
                "column": "__nm_route",
                "owner": {
                  "declaration": "@frames/services/acceleration.resources.json#route",
                  "frame_id": "services",
                },
                "table": "otel_traces",
              },
            },
          ],
        },
      }
    `);
    store.dispose();
  });

  it('reuse a prepared statement while the discovery node is the same and not after it changes', async () => {
    const current = { node: installed(column('route', ROUTE)) };
    const { compiler, instance, store } = await fixture(NAMES, declared({ route: ROUTE }), current);
    const statementOf = parsedStatement(THRESHOLD);
    const compiled = compiler.compileStatement(instance, statementOf, WINDOW);
    const prepared = createPreparingMockDBEngine(compiler).prepare(
      compiled,
      compiled.reads!,
      instance,
      new Set(),
    );
    const same = compiler.rereads(prepared, instance, WINDOW, {});
    current.node = installed(
      column('route', ROUTE),
      column('method', "SpanAttributes['http.method']"),
    );
    const changed = compiler.rereads(prepared, instance, WINDOW, {});
    expect({
      discoveries: compiled.reads!.discoveries.map(({ table }) => table),
      same,
      changed,
    }).toEqual({ discoveries: ['otel_traces'], same: true, changed: false });
    store.dispose();
  });
});

describe('stored column level cost', () => {
  /** The median microseconds of five rounds of `count` unprepared compiles of `sql`. */
  function perCompile(
    { compiler, instance }: Awaited<ReturnType<typeof fixture>>,
    sql: string,
    count: number,
  ): number {
    const query = clickhouseDialect.parseOrThrow(q.uncached, sql);
    const rounds: number[] = [];
    for (let round = 0; round < 6; round++) {
      const started = performance.now();
      for (let index = 0; index < count; index++) {
        compiler.compile(instance, query, WINDOW);
      }
      rounds.push(((performance.now() - started) * 1000) / count);
    }
    return rounds.slice(1).sort((a, b) => a - b)[2]!;
  }

  it('compiles a raw threshold level over a table with no, ten unmatched and two matched joined columns', async () => {
    const keys = [
      'http.route',
      'http.method',
      ...Array.from({ length: 8 }, (_, index) => `k${index}`),
    ];
    const expressions = Object.fromEntries(
      keys.map((key, index) => [`c${index}`, `SpanAttributes['${key}']`]),
    );
    const view = frame({ Service: "ResourceAttributes['service.name']", Requests: 'count()' });
    const joined = await fixture(view, declared(expressions), {
      node: installed(...Object.entries(expressions).map(([key, sql]) => column(key, sql))),
    });
    const none = await fixture(view, { resources: {} }, { node: installed() });
    const count = process.env.NOEMATA_ROLLUP_BENCH === undefined ? 5 : 2000;
    const unmatched =
      "SELECT Service, countIf(StatusCode = 'Error') / count() AS rate FROM spans " +
      "WHERE Service != '' GROUP BY Service HAVING count() >= 20 ORDER BY rate DESC";
    const matched =
      `SELECT Service, countIf(${ROUTE} = '/health') / count() AS rate FROM spans ` +
      "WHERE SpanAttributes['http.method'] != '' GROUP BY Service HAVING count() >= 20 ORDER BY rate DESC";
    const timings = {
      none: perCompile(none, unmatched, count),
      unmatched: perCompile(joined, unmatched, count),
      matched: perCompile(joined, matched, count),
    };
    if (process.env.NOEMATA_ROLLUP_BENCH !== undefined) {
      process.stdout.write(
        `no joined columns ${timings.none.toFixed(1)} us, ten unmatched ${timings.unmatched.toFixed(1)} us, ` +
          `two matched ${timings.matched.toFixed(1)} us\n`,
      );
    }
    const uses = joined.compiler
      .compile(joined.instance, clickhouseDialect.parseOrThrow(q.uncached, matched), WINDOW)
      .resources.uses.map((use) => ('stored_column' in use ? use.stored_column.column : ''));
    expect(uses.sort()).toEqual(['__nm_c0', '__nm_c1']);
    joined.store.dispose();
    none.store.dispose();
  });
});

describe('prepared statements over stored columns', () => {
  it('reuses a prepared statement while the discovery node is the same and not after it changes', async () => {
    const current = { node: installed(column('route', ROUTE)) };
    const { compiler, instance, store } = await fixture(SPANS, declared({ route: ROUTE }), current);
    const compiled = compiler.compileStatement(instance, statement(['Route']), WINDOW);
    const prepared = createPreparingMockDBEngine(compiler).prepare(
      compiled,
      compiled.reads!,
      instance,
      new Set(),
    );
    const same = compiler.rereads(prepared, instance, WINDOW, {});
    current.node = installed();
    const changed = compiler.rereads(prepared, instance, WINDOW, {});
    expect({
      discoveries: compiled.reads!.discoveries.map(({ table }) => table),
      same,
      changed,
    }).toEqual({ discoveries: ['otel_traces'], same: true, changed: false });
    store.dispose();
  });
});

describe('the noemata.db.resources value of a plan', () => {
  it("holds the compile's uses, and is null for a compile that read no resource", async () => {
    const current: { node: InstalledResourcesNode | undefined } = {
      node: installed(column('route', ROUTE)),
    };
    const { compiler, instance, store } = await fixture(SPANS, declared({ route: ROUTE }), current);
    using regions = new ExecutionRegions();
    const driver = {
      queryDialect: clickhouseDialect,
      render: clickhouseDialect.render.bind(clickhouseDialect),
      bind: bindMockStatement,
    };
    const planned = (items: readonly string[]) => {
      const compiled = compiler.compileStatement(instance, statement(items), WINDOW);
      const plan = EnginePlan.of(compiledPlan(driver, compiled, { regions, target: CLOSED_PLAN }));
      return decodeResourceUses(plan.resourceUses) ?? null;
    };
    const route = planned(['Route']);
    current.node = installed();
    const none = planned(['Route']);
    expect({ route, none }).toEqual({
      route: [
        {
          stored_column: {
            table: 'otel_traces',
            column: '__nm_route',
            owner: { declaration: `${FILE}#route`, frame_id: 'services' },
          },
        },
      ],
      none: null,
    });
    store.dispose();
  });

  it("holds the uses of the compile that created a prepared statement's shape", async () => {
    const current = { node: installed(column('route', ROUTE)) };
    const { compiler, instance, store } = await fixture(SPANS, declared({ route: ROUTE }), current);
    const compiled = compiler.compileStatement(instance, statement(['Route']), WINDOW);
    const prepared = createPreparingMockDBEngine(compiler).prepare(
      compiled,
      compiled.reads!,
      instance,
      new Set(),
    );
    expect(decodeResourceUses(prepared.resourceUses)).toEqual([
      {
        stored_column: {
          table: 'otel_traces',
          column: '__nm_route',
          owner: { declaration: `${FILE}#route`, frame_id: 'services' },
        },
      },
    ]);
    store.dispose();
  });
});
