import { describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import {
  AliasCapturesPhysicalTableError,
  UndeclaredColumnError,
} from '@noemata/sql/compile/compile_errors.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { q } from '@noemata/sql/query_node.ts';
import type { ResourceChecks } from '../db/resources/check_resources.ts';
import { ViewCompiler } from '../db/view_compiler.ts';
import { testColumnCodec, testColumnType, testIndexType } from '../testing/column_type.ts';
import { TEST_COMPILER_DRIVER, discovered } from '../testing/compile_view.ts';
import { createFrameFixture, type FrameFixtureFile } from '../testing/frame_fixture.ts';
import { testProjectionItem } from '../testing/projection_item.ts';
import { serializeDiagnosticsById } from '../testing/serialize_diagnostics.ts';
import { TEST_NODE_HOST } from '../testing/test_node_host.ts';
import { passThroughViewDialect } from '../testing/test_view_dialect.ts';
import { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import type { ViewNode } from '../view/model/view_node.ts';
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

const COLUMNS = {
  Timestamp: { type: 'DateTime64(9)' },
  ServiceName: { type: 'LowCardinality(String)' },
  Body: { type: 'String' },
};

/** The `logs` frame: tables over declared tables, a disabled declaration, and a table without one. */
const LOGS: FrameDefinition = {
  view: {
    tables: {
      logs: {
        table: { from: 'otel_logs', timestamp: 'Timestamp', with: { Size: 'length(Body)' } },
      },
      errors: { table: { from: 'logs', where: "Body != ''" } },
      otel_traces: { table: {} },
      archived: { table: { from: 'archive_logs' } },
      metrics: { table: { from: 'otel_metrics' } },
      parts: { table: { from: 'system.parts' } },
      recent: { table: { from: 'recent_logs' } },
      spans: {
        table: {
          from: {
            query: {
              from: 'otel_logs',
              inner_join: { from: 'otel_spans', using: ['ServiceName'] },
            },
          },
        },
      },
    },
  },
};

const LOGS_TABLES: ResourcesFileDefinition = {
  resources: {
    otel_logs: { enabled: true, table: { managed: false, columns: COLUMNS } },
    otel_traces: {
      enabled: true,
      table: { managed: false, columns: { ServiceName: COLUMNS.ServiceName } },
    },
    otel_spans: {
      enabled: true,
      table: {
        managed: false,
        columns: { ServiceName: COLUMNS.ServiceName, 'Events.Name': { type: 'Array(String)' } },
      },
    },
    archive: {
      enabled: true,
      table: { managed: false, name: 'archive_logs', database: 'cold', columns: COLUMNS },
    },
    otel_metrics: { enabled: false, table: { managed: false, columns: COLUMNS } },
    recent_logs: {
      enabled: true,
      inline_view: { query: { from: 'otel_logs', where: 'Timestamp > now() - 3600' } },
    },
  },
};

/** The `app` frame, which imports `logs` and `errors` and derives a table from each. */
const APP: FrameDefinition = {
  view: {
    imports: { logs: { tables: ['logs', 'errors'] } },
    tables: {
      checkout: { table: { from: 'errors', where: "ServiceName = 'checkout'" } },
    },
  },
};

async function fixtureWith(files: Record<string, FrameFixtureFile> = {}) {
  return createFrameFixture({
    '@frames/logs/index.frame.json': LOGS,
    '@frames/logs/tables.resources.json': LOGS_TABLES,
    '@frames/app/index.frame.json': APP,
    ...files,
  });
}

/** What each relation of `view` reads: its physical table, its declared columns, and its tagged `from`. */
function serializeReads(view: ViewNode): Record<string, unknown> {
  return Object.fromEntries(
    Array.from(view.relations, ([name, relation]) => [
      name,
      {
        table: relation.table,
        declared:
          relation.declaredColumns === undefined ? null : [...relation.declaredColumns.keys()],
        ...(relation.relation !== undefined ? { relation: relation.relation } : {}),
      },
    ]),
  );
}

/** The SQL `store` compiles `text` to against the view of `frame`, or the name of the error that refuses it. */
async function compile(store: FrameStore, frame: string, text: string): Promise<string> {
  const { invocation } = await store.resolveRouteView({ frame: { id: frame, query: {} } });
  const instance = new ViewInstanceNode(invocation, null, TEST_NODE_HOST);
  const dialect = store.dialect.query;
  const compiler = new ViewCompiler(
    { ...TEST_COMPILER_DRIVER, queryDialect: dialect },
    discovered(() => undefined),
  );
  try {
    return renderCompiledQuery(
      compiler.compile(instance, dialect.parseOrThrow(q.uncached, text), { filters: [] }),
      dialect,
    ).sql;
  } catch (error) {
    if (UndeclaredColumnError.is(error) || AliasCapturesPhysicalTableError.is(error)) {
      return error.name;
    }
    throw error;
  }
}

/** The `validateAll` errors by file path, as `pointer message` lines. */
async function validationErrors(store: FrameStore): Promise<Record<string, string[]>> {
  const { diagnostics } = await store.validateAll();
  return serializeDiagnosticsById(diagnostics.errors);
}

describe('view tables over declared tables', () => {
  it('binds a table to the enabled declaration its `from` names on the same frame', async () => {
    const store = (await fixtureWith()).store({});
    expect(serializeReads(await store.getViewNode('logs'))).toMatchInlineSnapshot(`
      {
        "archived": {
          "declared": [
            "Timestamp",
            "ServiceName",
            "Body",
          ],
          "table": "cold.archive_logs",
        },
        "errors": {
          "declared": [
            "Timestamp",
            "ServiceName",
            "Body",
          ],
          "table": "otel_logs",
        },
        "logs": {
          "declared": [
            "Timestamp",
            "ServiceName",
            "Body",
          ],
          "table": "otel_logs",
        },
        "metrics": {
          "declared": null,
          "table": "otel_metrics",
        },
        "otel_traces": {
          "declared": [
            "ServiceName",
          ],
          "table": "otel_traces",
        },
        "parts": {
          "declared": null,
          "table": "system.parts",
        },
        "recent": {
          "declared": null,
          "relation": {
            "query": {
              "as": "otel_logs",
              "from": {
                "unbound_query": {
                  "from": "otel_logs",
                  "select": [
                    {
                      "identifier": "Timestamp",
                    },
                    {
                      "identifier": "ServiceName",
                    },
                    {
                      "identifier": "Body",
                    },
                  ],
                },
              },
              "where": "Timestamp > now() - 3600",
            },
          },
          "table": "recent",
        },
        "spans": {
          "declared": null,
          "relation": {
            "query": {
              "as": "otel_logs",
              "from": {
                "unbound_query": {
                  "from": "otel_logs",
                  "select": [
                    {
                      "identifier": "Timestamp",
                    },
                    {
                      "identifier": "ServiceName",
                    },
                    {
                      "identifier": "Body",
                    },
                  ],
                },
              },
              "inner_join": {
                "as": "otel_spans",
                "from": {
                  "unbound_query": {
                    "from": "otel_spans",
                    "select": [
                      {
                        "identifier": "ServiceName",
                      },
                      {
                        "identifier": "Events.Name",
                      },
                    ],
                  },
                },
                "using": [
                  "ServiceName",
                ],
              },
            },
          },
          "table": "otel_logs",
        },
      }
    `);
  });

  it('carries the declared columns along an import chain', async () => {
    const store = (await fixtureWith()).store({});
    expect(serializeReads(await store.getViewNode('app'))).toMatchInlineSnapshot(`
      {
        "checkout": {
          "declared": [
            "Timestamp",
            "ServiceName",
            "Body",
          ],
          "table": "otel_logs",
        },
        "errors": {
          "declared": [
            "Timestamp",
            "ServiceName",
            "Body",
          ],
          "table": "otel_logs",
        },
        "logs": {
          "declared": [
            "Timestamp",
            "ServiceName",
            "Body",
          ],
          "table": "otel_logs",
        },
      }
    `);
  });

  it('projects the declared columns by name in each position that reads the table', async () => {
    const store = (await fixtureWith()).store({});
    expect({
      direct: await compile(store, 'logs', 'SELECT * FROM logs'),
      derived: await compile(store, 'logs', 'SELECT * FROM errors'),
      qualified: await compile(store, 'logs', 'SELECT * FROM archived'),
      disabled: await compile(store, 'logs', 'SELECT * FROM metrics'),
      undeclaredTable: await compile(store, 'logs', 'SELECT * FROM parts'),
      inlineView: await compile(store, 'logs', 'SELECT * FROM recent'),
      join: await compile(store, 'logs', 'SELECT * FROM spans'),
      imported: await compile(store, 'app', 'SELECT * FROM logs'),
      derivedFromImport: await compile(store, 'app', 'SELECT * FROM checkout'),
    }).toMatchInlineSnapshot(`
      {
        "derived": "WITH errors AS (SELECT Timestamp, ServiceName, Body, length(Body) AS Size FROM otel_logs WHERE Body != '') SELECT * FROM (SELECT * FROM errors)",
        "derivedFromImport": "WITH checkout AS (SELECT Timestamp, ServiceName, Body, length(Body) AS Size FROM otel_logs WHERE Body != '' AND ServiceName = 'checkout') SELECT * FROM (SELECT * FROM checkout)",
        "direct": "WITH logs AS (SELECT Timestamp, ServiceName, Body, length(Body) AS Size FROM otel_logs) SELECT * FROM (SELECT * FROM logs)",
        "disabled": "WITH metrics AS (SELECT * FROM otel_metrics) SELECT * FROM (SELECT * FROM metrics)",
        "imported": "WITH logs AS (SELECT Timestamp, ServiceName, Body, length(Body) AS Size FROM otel_logs) SELECT * FROM (SELECT * FROM logs)",
        "inlineView": "WITH recent AS (SELECT * FROM (SELECT * FROM (SELECT Timestamp, ServiceName, Body FROM otel_logs) AS otel_logs WHERE Timestamp > now() - 3600)) SELECT * FROM (SELECT * FROM recent)",
        "join": "WITH spans AS (SELECT * FROM (SELECT Timestamp, ServiceName, Body FROM otel_logs) AS otel_logs INNER JOIN (SELECT ServiceName, \`Events.Name\` FROM otel_spans) AS otel_spans USING (ServiceName)) SELECT * FROM (SELECT * FROM spans)",
        "qualified": "WITH archived AS (SELECT Timestamp, ServiceName, Body FROM cold.archive_logs) SELECT * FROM (SELECT * FROM archived)",
        "undeclaredTable": "WITH parts AS (SELECT * FROM system.parts) SELECT * FROM (SELECT * FROM parts)",
      }
    `);
  });

  it('keeps the name of a declared table as the alias of the level that replaces it', async () => {
    const fixture = await fixtureWith({
      '@frames/logs/index.frame.json': {
        view: {
          tables: {
            // A level without a join qualifies a column with the table's name.
            selected: {
              table: {
                from: { query: { select: ['otel_logs.Body'], from: 'otel_logs' } },
              },
            },
            // The root names the alias itself, which is also the declared table.
            otel_traces: {
              table: {
                from: {
                  query: { from: 'otel_traces', where: "otel_traces.ServiceName != ''" },
                },
              },
            },
            // A derivation's level qualifies a column with the physical table's name.
            archived: { table: { from: 'archive_logs' } },
            cold: {
              table: {
                from: { query: { from: 'archived', where: "archive_logs.Body != ''" } },
              },
            },
            // A stated alias is kept.
            renamed: {
              table: {
                from: {
                  query: {
                    select: ['l.Body'],
                    from: 'otel_logs',
                    as: 'l',
                    inner_join: {
                      from: 'otel_spans',
                      on: 'l.ServiceName = otel_spans.ServiceName',
                    },
                  },
                },
              },
            },
          },
        },
      } satisfies FrameDefinition,
      '@frames/app/index.frame.json': { view: { tables: {} } } satisfies FrameDefinition,
    });
    const store = fixture.store({});
    expect({
      selected: await compile(store, 'logs', 'SELECT * FROM selected'),
      ownAlias: await compile(store, 'logs', 'SELECT * FROM otel_traces'),
      derived: await compile(store, 'logs', 'SELECT * FROM cold'),
      renamed: await compile(store, 'logs', 'SELECT * FROM renamed'),
      errors: await validationErrors(store),
    }).toMatchInlineSnapshot(`
      {
        "derived": "WITH cold AS (SELECT * FROM (SELECT * FROM (SELECT Timestamp, ServiceName, Body FROM cold.archive_logs) AS archive_logs WHERE archive_logs.Body != '')) SELECT * FROM (SELECT * FROM cold)",
        "errors": {},
        "ownAlias": "WITH otel_traces AS (SELECT * FROM (SELECT * FROM (SELECT ServiceName FROM otel_traces) AS otel_traces WHERE otel_traces.ServiceName != '')) SELECT * FROM (SELECT * FROM otel_traces)",
        "renamed": "WITH renamed AS (SELECT * FROM (SELECT l.Body FROM (SELECT Timestamp, ServiceName, Body FROM otel_logs) AS l INNER JOIN (SELECT ServiceName, \`Events.Name\` FROM otel_spans) AS otel_spans ON l.ServiceName = otel_spans.ServiceName)) SELECT * FROM (SELECT * FROM renamed)",
        "selected": "WITH selected AS (SELECT * FROM (SELECT otel_logs.Body FROM (SELECT Timestamp, ServiceName, Body FROM otel_logs) AS otel_logs)) SELECT * FROM (SELECT * FROM selected)",
      }
    `);
  });

  it('reads a `with` CTE of a query level where a name of the level names the CTE', async () => {
    const filtered = (from: string) => ({ cte: { query: { from, where: "ServiceName != ''" } } });
    const fixture = await fixtureWith({
      '@frames/logs/index.frame.json': {
        view: {
          tables: {
            // The definition of `otel_logs` reads the table; `otel_spans` and the level read the CTEs.
            named: {
              table: {
                from: {
                  query: {
                    with: { otel_spans: filtered('otel_logs'), otel_logs: filtered('otel_logs') },
                    from: 'otel_logs',
                    inner_join: { from: 'otel_spans', using: ['ServiceName'] },
                  },
                },
              },
            },
            // The root names a CTE with the name of the alias and of its declared table.
            otel_traces: {
              table: {
                from: {
                  query: { with: { otel_traces: filtered('otel_spans') }, from: 'otel_traces' },
                },
              },
            },
            // The root names a CTE with the name of an inline view.
            recent: {
              table: {
                from: {
                  query: { with: { recent_logs: filtered('otel_spans') }, from: 'recent_logs' },
                },
              },
            },
          },
        },
      } satisfies FrameDefinition,
      '@frames/app/index.frame.json': { view: { tables: {} } } satisfies FrameDefinition,
    });
    const store = fixture.store({});
    expect({
      named: await compile(store, 'logs', 'SELECT * FROM named'),
      rootNamedAfterTable: await compile(store, 'logs', 'SELECT * FROM otel_traces'),
      rootNamedAfterInlineView: await compile(store, 'logs', 'SELECT * FROM recent'),
    }).toMatchInlineSnapshot(`
      {
        "named": "WITH named AS (SELECT * FROM (WITH otel_spans AS (SELECT * FROM otel_logs WHERE ServiceName != ''), otel_logs AS (SELECT * FROM (SELECT Timestamp, ServiceName, Body FROM otel_logs) AS otel_logs WHERE ServiceName != '') SELECT * FROM otel_logs INNER JOIN otel_spans USING (ServiceName))) SELECT * FROM (SELECT * FROM named)",
        "rootNamedAfterInlineView": "WITH recent AS (SELECT * FROM (WITH recent_logs AS (SELECT * FROM (SELECT ServiceName, \`Events.Name\` FROM otel_spans) AS otel_spans WHERE ServiceName != '') SELECT * FROM recent_logs)) SELECT * FROM (SELECT * FROM recent)",
        "rootNamedAfterTable": "WITH otel_traces AS (SELECT * FROM (WITH otel_traces AS (SELECT * FROM (SELECT ServiceName, \`Events.Name\` FROM otel_spans) AS otel_spans WHERE ServiceName != '') SELECT * FROM otel_traces)) SELECT * FROM (SELECT * FROM otel_traces)",
      }
    `);
  });

  it('refuses a query that reads a column the declaration does not list', async () => {
    const store = (await fixtureWith()).store({});
    expect({
      direct: await compile(store, 'logs', 'SELECT TraceId FROM logs'),
      imported: await compile(store, 'app', 'SELECT SeverityText FROM checkout'),
      disabled: await compile(store, 'logs', 'SELECT TraceId FROM metrics'),
    }).toMatchInlineSnapshot(`
      {
        "direct": "UndeclaredColumnError",
        "disabled": "WITH metrics AS (SELECT TraceId FROM otel_metrics) SELECT * FROM (SELECT TraceId FROM metrics)",
        "imported": "UndeclaredColumnError",
      }
    `);
  });

  it('refuses one query that reads an alias named after its declared table and a renaming alias of that table', async () => {
    const fixture = await fixtureWith({
      '@frames/logs/index.frame.json': {
        view: {
          tables: {
            otel_logs: { table: {} },
            errors: { table: { from: 'otel_logs', where: "Body != ''" } },
            otel_metrics: { table: {} },
            gauges: { table: { from: 'otel_metrics', where: "Body != ''" } },
          },
        },
      } satisfies FrameDefinition,
      '@frames/app/index.frame.json': { view: { tables: {} } } satisfies FrameDefinition,
    });
    const store = fixture.store({});
    const { diagnostics } = await store.validateAll();
    expect({
      alone: await compile(store, 'logs', 'SELECT * FROM otel_logs'),
      // The CTE of `otel_logs` selects the declared columns, and `errors` reads `FROM otel_logs`.
      declared: await compile(
        store,
        'logs',
        'SELECT * FROM otel_logs UNION ALL SELECT * FROM errors',
      ),
      // The declaration of `otel_metrics` is disabled, so the bare alias has no CTE.
      undeclared: await compile(
        store,
        'logs',
        'SELECT * FROM otel_metrics UNION ALL SELECT * FROM gauges',
      ),
      warnings: serializeDiagnosticsById(diagnostics.warnings),
    }).toMatchInlineSnapshot(`
      {
        "alone": "WITH otel_logs AS (SELECT Timestamp, ServiceName, Body FROM otel_logs) SELECT * FROM (SELECT * FROM otel_logs)",
        "declared": "AliasCapturesPhysicalTableError",
        "undeclared": "WITH gauges AS (SELECT * FROM otel_metrics WHERE Body != '') SELECT * FROM (SELECT * FROM otel_metrics UNION ALL SELECT * FROM gauges)",
        "warnings": {
          "logs": [
            "/view/tables/errors Alias "errors" reads the physical table "otel_logs", which is itself a scoped view alias here, so "errors" DERIVES from it and already carries its filter and scalars. A single query that reads both is refused at compile time (AliasCapturesPhysicalTableError): ClickHouse resolves the "otel_logs" CTE inside "errors"'s FROM, applying that filter and projection a second time. Different panels reading different aliases are fine — a nested subquery still counts as one query. Give "otel_logs" a semantic alias name distinct from the physical table to remove the hazard. See @frames/@noemata/docs/frames/views.md ("Derived tables").",
          ],
        },
      }
    `);
  });

  it('reports the expressions of a view table that read an undeclared column', async () => {
    const fixture = await fixtureWith({
      '@frames/logs/index.frame.json': {
        view: {
          tables: {
            logs: {
              table: {
                from: 'otel_logs',
                timestamp: 'TimestampTime',
                where: "SeverityText != '' AND arrayExists(part -> part != '', [Body])",
                with: {
                  Size: 'length(Body)',
                  Level: 'upper(SeverityText)',
                  Large: 'Size > 1000',
                  // A qualified name cannot be listed, so the expression is not checked.
                  Qualified: 'otel_logs.SeverityNumber',
                },
              },
            },
            errors: { table: { from: 'logs', where: 'SeverityNumber >= 17' } },
            // The declaration of `otel_metrics` is disabled.
            metrics: { table: { from: 'otel_metrics', where: "MetricName != ''" } },
          },
        },
      } satisfies FrameDefinition,
      '@frames/app/index.frame.json': {
        view: {
          imports: { logs: { tables: ['errors'], where: "TraceId != ''" } },
          tables: {
            checkout: { table: { from: 'errors', where: "SpanId != '' AND Level = 'ERROR'" } },
          },
        },
      } satisfies FrameDefinition,
    });
    expect(await validationErrors(fixture.store({ resources: CHECKS }))).toMatchInlineSnapshot(`
      {
        "app": [
          "/view/imports/logs/where \`where\` of table "errors" reads "TraceId", but the \`table\` entry that declares "otel_logs" lists no column "TraceId". A declared table has the columns of its declaration. Add the column to the declaration, or read a declared column.",
          "/view/tables/checkout/table/where \`where\` of table "checkout" reads "SpanId", but the \`table\` entry that declares "otel_logs" lists no column "SpanId". A declared table has the columns of its declaration. Add the column to the declaration, or read a declared column.",
        ],
        "logs": [
          "/view/tables/logs/table/timestamp \`timestamp\` of table "logs" reads "TimestampTime", but the \`table\` entry that declares "otel_logs" lists no column "TimestampTime". A declared table has the columns of its declaration. Add the column to the declaration, or read a declared column.",
          "/view/tables/logs/table/where \`where\` of table "logs" reads "SeverityText", but the \`table\` entry that declares "otel_logs" lists no column "SeverityText". A declared table has the columns of its declaration. Add the column to the declaration, or read a declared column.",
          "/view/tables/logs/table/with/Level \`with.Level\` of table "logs" reads "SeverityText", but the \`table\` entry that declares "otel_logs" lists no column "SeverityText". A declared table has the columns of its declaration. Add the column to the declaration, or read a declared column.",
          "/view/tables/errors/table/where \`where\` of table "errors" reads "SeverityNumber", but the \`table\` entry that declares "otel_logs" lists no column "SeverityNumber". A declared table has the columns of its declaration. Add the column to the declaration, or read a declared column.",
        ],
      }
    `);
  });

  it('reports the resources of a declared table that read an undeclared column', async () => {
    const fixture = await fixtureWith({
      '@frames/app/app.resources.json': {
        resources: {
          severity: {
            enabled: true,
            column: { table: 'checkout', expression: 'lower(SeverityText)' },
          },
          size: { enabled: true, column: { table: 'checkout', expression: 'Size * 2' } },
          by_trace: {
            enabled: true,
            projection: { table: 'logs', order_by: ['TraceId', 'Timestamp'] },
          },
        },
      } satisfies ResourcesFileDefinition,
    });
    expect(await validationErrors(fixture.store({ resources: CHECKS }))).toMatchInlineSnapshot(`
      {
        "@frames/app/app.resources.json": [
          "/resources/severity/column/expression Resource "severity": the \`table\` entry that declares "otel_logs" lists no column "SeverityText". Add the column to the declaration, or read a declared column.",
          "/resources/by_trace/projection/order_by/0 Resource "by_trace": the \`table\` entry that declares "otel_logs" lists no column "TraceId". Add the column to the declaration, or read a declared column.",
        ],
      }
    `);
  });
});
