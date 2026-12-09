import { describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import {
  NO_INSTALLED_RESOURCES,
  type InstalledResources,
} from '@noemata/db/resources/installed_resources.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import {
  AliasCapturesPhysicalTableError,
  UndeclaredColumnError,
} from '@noemata/sql/compile/compile_errors.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { q } from '@noemata/sql/query_node.ts';
import type { ResourceChecks } from '../db/resources/check_resources.ts';
import { definitionKey } from '../db/resources/definition_keys.ts';
import { ViewCompiler } from '../db/view_compiler.ts';
import { testColumnCodec, testColumnType, testIndexType } from '../testing/column_type.ts';
import { TEST_COMPILER_DRIVER, discovered } from '../testing/compile_view.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { testProjectionItem } from '../testing/projection_item.ts';
import { TEST_NODE_HOST } from '../testing/test_node_host.ts';
import { passThroughViewDialect } from '../testing/test_view_dialect.ts';
import { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import type { PendingTable, PendingTables } from '../view/model/pending_table.ts';
import type { FrameStore } from './frame_store.ts';

const CHECKS: ResourceChecks = {
  deployment: 'noemata',
  dialect: passThroughViewDialect(clickhouseDialect),
  supports: () => ({ ok: true }),
  projectionItem: testProjectionItem(clickhouseDialect),
  columnType: testColumnType,
  columnCodec: testColumnCodec,
  indexType: testIndexType,
};

/** The `logs` frame: tables over three declared tables. */
const LOGS: FrameDefinition = {
  view: {
    tables: {
      logs: {
        table: { from: 'otel_logs', timestamp: 'Timestamp', with: { Size: 'length(Body)' } },
      },
      errors: { table: { from: 'logs', where: "EventName != ''" } },
      otel_spans: { table: {} },
      joined: {
        table: {
          from: {
            query: {
              from: 'otel_logs',
              inner_join: { from: 'otel_links', using: ['ServiceName'] },
            },
          },
        },
      },
    },
  },
};

const TABLES = '@frames/logs/tables.resources.json';

const LOGS_TABLES: ResourcesFileDefinition = {
  resources: {
    otel_logs: {
      enabled: true,
      table: {
        managed: true,
        columns: {
          Timestamp: { type: 'DateTime64(9)' },
          ServiceName: { type: 'LowCardinality(String)' },
          Body: { type: 'String' },
          EventName: { type: 'String', default: "''" },
        },
        engine: { merge_tree: {} },
        order_by: ['Timestamp'],
      },
    },
    otel_spans: {
      enabled: true,
      table: {
        managed: true,
        columns: { ServiceName: { type: 'LowCardinality(String)' }, Name: { type: 'String' } },
        engine: { merge_tree: {} },
        order_by: ['ServiceName'],
      },
    },
    otel_links: {
      enabled: true,
      table: { managed: false, columns: { ServiceName: { type: 'LowCardinality(String)' } } },
    },
    event: { enabled: true, column: { table: 'logs', expression: 'lower(EventName)' } },
    size: { enabled: true, column: { table: 'logs', expression: 'length(Body)' } },
    span_name: { enabled: true, column: { table: 'otel_spans', expression: 'lower(Name)' } },
  },
};

/**
 * The `aliased` frame: a view table named after its declared table, and a
 * table that derives from it under another name.
 */
const ALIASED: FrameDefinition = {
  view: {
    tables: {
      otel_logs: { table: {} },
      named: { table: { from: 'otel_logs', where: "EventName != ''" } },
    },
  },
};

const ALIASED_TABLES = '@frames/aliased/tables.resources.json';

/** The entry of `aliased` declares two columns of the table that the entry of `logs` manages. */
const ALIASED_DECLARATION: ResourcesFileDefinition = {
  resources: {
    otel_logs: {
      enabled: true,
      table: {
        managed: false,
        columns: { Body: { type: 'String' }, EventName: { type: 'String' } },
      },
    },
  },
};

/** The `service` frame, whose route param scopes the imported `logs` table by `ServiceName`. */
const SERVICE: FrameDefinition = {
  view: { imports: { logs: { tables: ['logs'] } }, tables: {} },
  scope: { params: ['ServiceName'] },
};

/** What the next publication adds to `otel_logs`: the column `EventName`. */
const ADDED: PendingTable = {
  added: { columns: new Map([['EventName', { type: 'String', default: "''" }]]) },
};

/** The next publication adds `EventName` to `otel_logs` and creates `otel_spans` and `otel_links`. */
const PENDING: PendingTables = new Map<string, PendingTable>([
  [`${TABLES}#otel_logs`, ADDED],
  [`${ALIASED_TABLES}#otel_logs`, ADDED],
  [`${TABLES}#otel_spans`, { created: {} }],
  [`${TABLES}#otel_links`, { created: {} }],
]);

async function stores(): Promise<{ checkout: FrameStore; pending: FrameStore }> {
  const fixture = await createFrameFixture({
    '@frames/logs/index.frame.json': LOGS,
    [TABLES]: LOGS_TABLES,
    '@frames/aliased/index.frame.json': ALIASED,
    [ALIASED_TABLES]: ALIASED_DECLARATION,
    '@frames/service/{ServiceName}/index.frame.json': SERVICE,
  });
  const checkout = fixture.store({ resources: CHECKS });
  return { checkout, pending: checkout.withPendingTables(PENDING) };
}

/** The discovery of `otel_logs` with the stored column `__nm_size` of the `size` entry installed. */
function installedSize(store: FrameStore): InstalledResources {
  const expression = store.dialect.query.parseExpressionOrThrow(q.uncached, 'length(Body)');
  return {
    ...NO_INSTALLED_RESOURCES,
    columns: new Map([
      [
        definitionKey(expression, store.dialect.query),
        {
          name: '__nm_size',
          expression,
          type: 'UInt64',
          exact: true,
          substitutable: true,
          scoped: null,
          retired: false,
          owner: { declaration: `${TABLES}#size`, frame_id: 'logs', expression },
          materialized: true,
        },
      ],
    ]),
  };
}

/**
 * The SQL `store` compiles `text` to against the view of the route `frame`,
 * or the name of the error that refuses a query whose CTE would capture a
 * table name or that reads an undeclared column. `otel_logs` has the
 * resources `installed`, and no other table has any.
 */
async function compile(
  store: FrameStore,
  frame: string,
  text: string,
  query: Record<string, string> = {},
  installed: InstalledResources | undefined = undefined,
): Promise<string> {
  const { invocation } = await store.resolveRouteView({ frame: { id: frame, query } });
  const instance = new ViewInstanceNode(invocation, null, TEST_NODE_HOST);
  const dialect = store.dialect.query;
  const compiler = new ViewCompiler(
    { ...TEST_COMPILER_DRIVER, queryDialect: dialect },
    discovered((table) => (table === 'otel_logs' ? installed : undefined)),
  );
  try {
    const compiled = compiler.compile(instance, dialect.parseOrThrow(q.uncached, text), {
      filters: [],
    });
    return renderCompiledQuery(compiled, dialect).sql;
  } catch (error) {
    if (AliasCapturesPhysicalTableError.is(error) || UndeclaredColumnError.is(error)) {
      return error.name;
    }
    throw error;
  }
}

describe('a store with pending tables', () => {
  it('reads a pending table as the next publication leaves it, in each position that reads the table', async () => {
    const { pending } = await stores();
    expect({
      addedColumn: await compile(pending, 'logs', 'SELECT * FROM logs'),
      named: await compile(pending, 'logs', 'SELECT EventName, Size FROM logs'),
      derived: await compile(pending, 'logs', 'SELECT count() FROM errors'),
      createdTable: await compile(pending, 'logs', 'SELECT Name FROM otel_spans'),
      join: await compile(pending, 'logs', 'SELECT * FROM joined'),
    }).toMatchInlineSnapshot(`
      {
        "addedColumn": "WITH logs AS (SELECT Timestamp, ServiceName, Body, EventName, length(Body) AS Size FROM (SELECT Timestamp, ServiceName, Body, added_column('String', '') AS EventName FROM otel_logs) AS otel_logs) SELECT * FROM (SELECT * FROM logs)",
        "createdTable": "WITH otel_spans AS (SELECT Name FROM (SELECT ServiceName, Name FROM empty_table('ServiceName LowCardinality(String)', 'Name String')) AS otel_spans) SELECT * FROM (SELECT Name FROM otel_spans)",
        "derived": "WITH errors AS (SELECT EventName FROM (SELECT Timestamp, ServiceName, Body, added_column('String', '') AS EventName FROM otel_logs) AS otel_logs WHERE EventName != '') SELECT * FROM (SELECT count() FROM errors)",
        "join": "WITH joined AS (SELECT * FROM (SELECT Timestamp, ServiceName, Body, added_column('String', '') AS EventName FROM otel_logs) AS otel_logs INNER JOIN (SELECT ServiceName FROM empty_table('ServiceName LowCardinality(String)')) AS otel_links USING (ServiceName)) SELECT * FROM (SELECT * FROM joined)",
        "named": "WITH logs AS (SELECT Body, EventName, length(Body) AS Size FROM (SELECT Timestamp, ServiceName, Body, added_column('String', '') AS EventName FROM otel_logs) AS otel_logs) SELECT * FROM (SELECT EventName, Size FROM logs)",
      }
    `);
  });

  it('keeps the declared columns and the route predicates of a direct read', async () => {
    const { pending } = await stores();
    const view = await pending.getViewNode('logs');
    const logs = view.relations.get('logs')!;
    expect({
      relation: logs.relation ?? null,
      declared: [...(logs.declaredColumns?.keys() ?? [])],
      scoped: await compile(pending, 'service/{ServiceName}', 'SELECT count() FROM logs', {
        ServiceName: 'checkout',
      }),
    }).toMatchInlineSnapshot(`
      {
        "declared": [
          "Timestamp",
          "ServiceName",
          "Body",
          "EventName",
        ],
        "relation": null,
        "scoped": "WITH logs AS (SELECT ServiceName FROM (SELECT Timestamp, ServiceName, Body, added_column('String', '') AS EventName FROM otel_logs) AS otel_logs WHERE ServiceName = {ServiceName:String}) SELECT * FROM (SELECT count() FROM logs)",
      }
    `);
  });

  it('reads the expression of a `column` entry over a pending column and over a pending table', async () => {
    const { checkout, pending } = await stores();
    const installed = installedSize(checkout);
    expect({
      issues: (await pending.validateAll()).diagnostics.errors,
      // The database holds no stored column of an expression over a pending column or table.
      pendingColumn: await compile(pending, 'logs', 'SELECT lower(EventName) AS event FROM logs'),
      pendingTable: await compile(pending, 'logs', 'SELECT lower(Name) AS name FROM otel_spans'),
      // The level that adds the pending column does not select the table's stored columns.
      storedColumn: await compile(pending, 'logs', 'SELECT Size FROM logs', {}, installed),
      storedColumnOfCheckout: await compile(
        checkout,
        'logs',
        'SELECT Size FROM logs',
        {},
        installed,
      ),
    }).toMatchInlineSnapshot(`
      {
        "issues": [],
        "pendingColumn": "WITH logs AS (SELECT EventName FROM (SELECT Timestamp, ServiceName, Body, added_column('String', '') AS EventName FROM otel_logs) AS otel_logs) SELECT * FROM (SELECT lower(EventName) AS event FROM logs)",
        "pendingTable": "WITH otel_spans AS (SELECT Name FROM (SELECT ServiceName, Name FROM empty_table('ServiceName LowCardinality(String)', 'Name String')) AS otel_spans) SELECT * FROM (SELECT lower(Name) AS name FROM otel_spans)",
        "storedColumn": "WITH logs AS (SELECT Body, length(Body) AS Size FROM (SELECT Timestamp, ServiceName, Body, added_column('String', '') AS EventName FROM otel_logs) AS otel_logs) SELECT * FROM (SELECT Size FROM logs)",
        "storedColumnOfCheckout": "WITH logs AS (SELECT __nm_size AS Size, __nm_size AS __nm_size FROM otel_logs) SELECT * FROM (SELECT Size FROM logs)",
      }
    `);
  });

  it('reaches a view table named after the pending table only from a query that reads it', async () => {
    const { checkout, pending } = await stores();
    const read = async (store: FrameStore) => ({
      alias: await compile(store, 'aliased', 'SELECT EventName FROM otel_logs'),
      derived: await compile(store, 'aliased', 'SELECT count() FROM named'),
      both: await compile(
        store,
        'aliased',
        'SELECT Body FROM otel_logs UNION ALL SELECT Body FROM named',
      ),
      joined: await compile(
        store,
        'aliased',
        'SELECT count() FROM otel_logs INNER JOIN named USING (Body)',
      ),
      undeclared: await compile(store, 'logs', 'SELECT SeverityText FROM logs'),
    });
    expect({
      checkout: await read(checkout),
      pending: await read(pending),
    }).toMatchInlineSnapshot(`
      {
        "checkout": {
          "alias": "SELECT EventName FROM otel_logs",
          "both": "AliasCapturesPhysicalTableError",
          "derived": "WITH named AS (SELECT EventName FROM otel_logs WHERE EventName != '') SELECT * FROM (SELECT count() FROM named)",
          "joined": "AliasCapturesPhysicalTableError",
          "undeclared": "UndeclaredColumnError",
        },
        "pending": {
          "alias": "WITH otel_logs AS (SELECT EventName FROM (SELECT Body, added_column('String', '') AS EventName FROM otel_logs) AS otel_logs) SELECT * FROM (SELECT EventName FROM otel_logs)",
          "both": "SELECT * FROM (WITH otel_logs AS (SELECT Body FROM (SELECT Body, added_column('String', '') AS EventName FROM otel_logs) AS otel_logs) SELECT * FROM (SELECT Body FROM otel_logs)) UNION ALL SELECT * FROM (WITH named AS (SELECT Body, EventName FROM (SELECT Body, added_column('String', '') AS EventName FROM otel_logs) AS otel_logs WHERE EventName != '') SELECT * FROM (SELECT Body FROM named))",
          "derived": "WITH named AS (SELECT EventName FROM (SELECT Body, added_column('String', '') AS EventName FROM otel_logs) AS otel_logs WHERE EventName != '') SELECT * FROM (SELECT count() FROM named)",
          "joined": "AliasCapturesPhysicalTableError",
          "undeclared": "UndeclaredColumnError",
        },
      }
    `);
  });

  it('computes an added column that a default reads and the entry does not declare', async () => {
    const { checkout } = await stores();
    // The entry of `aliased` declares `EventName` and does not declare `Source`.
    const pending = checkout.withPendingTables(
      new Map<string, PendingTable>([
        [
          `${ALIASED_TABLES}#otel_logs`,
          {
            added: {
              columns: new Map([
                ['EventName', { type: 'String', default: 'lower(Source)' }],
                ['Source', { type: 'String', default: "'collector'" }],
              ]),
            },
          },
        ],
      ]),
    );
    expect({
      read: await compile(pending, 'aliased', 'SELECT EventName FROM otel_logs'),
      undeclared: await compile(pending, 'aliased', 'SELECT Source FROM otel_logs'),
    }).toMatchInlineSnapshot(`
      {
        "read": "WITH otel_logs AS (SELECT EventName FROM (SELECT Body, EventName FROM (SELECT Body, added_column('String', lower(Source)) AS EventName, added_column('String', 'collector') AS Source FROM otel_logs)) AS otel_logs) SELECT * FROM (SELECT EventName FROM otel_logs)",
        "undeclared": "UndeclaredColumnError",
      }
    `);
  });

  it('resolves a column that a view expression qualifies with the name of a pending table', async () => {
    const fixture = await createFrameFixture({
      '@frames/logs/index.frame.json': {
        view: {
          tables: {
            logs: { table: { from: 'otel_logs', with: { Event: 'lower(otel_logs.EventName)' } } },
          },
        },
      } satisfies FrameDefinition,
      [TABLES]: {
        resources: { otel_logs: LOGS_TABLES.resources.otel_logs! },
      } satisfies ResourcesFileDefinition,
    });
    const checkout = fixture.store({ resources: CHECKS });
    const pending = checkout.withPendingTables(new Map([[`${TABLES}#otel_logs`, ADDED]]));
    expect({
      checkout: await compile(checkout, 'logs', 'SELECT Event FROM logs'),
      pending: await compile(pending, 'logs', 'SELECT Event FROM logs'),
    }).toMatchInlineSnapshot(`
      {
        "checkout": "WITH logs AS (SELECT Timestamp, ServiceName, Body, EventName, lower(otel_logs.EventName) AS Event FROM otel_logs) SELECT * FROM (SELECT Event FROM logs)",
        "pending": "WITH logs AS (SELECT Timestamp, ServiceName, Body, EventName, lower(otel_logs.EventName) AS Event FROM (SELECT Timestamp, ServiceName, Body, added_column('String', '') AS EventName FROM otel_logs) AS otel_logs) SELECT * FROM (SELECT Event FROM logs)",
      }
    `);
  });

  it('leaves the reads of the store it was made from unchanged', async () => {
    const { checkout, pending } = await stores();
    expect({
      checkout: await compile(checkout, 'logs', 'SELECT EventName FROM logs'),
      samePending: (await pending.getViewNode('logs')) === (await checkout.getViewNode('logs')),
    }).toMatchInlineSnapshot(`
      {
        "checkout": "WITH logs AS (SELECT EventName FROM otel_logs) SELECT * FROM (SELECT EventName FROM logs)",
        "samePending": false,
      }
    `);
    pending.dispose();
    expect(await compile(checkout, 'logs', 'SELECT Name FROM otel_spans')).toMatchInlineSnapshot(
      `"SELECT Name FROM otel_spans"`,
    );
  });
});
