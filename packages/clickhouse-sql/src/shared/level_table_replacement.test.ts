import { describe, expect, test } from 'vitest';
import { tableIdentifiers } from '@noemata/sql/compile/assembly.ts';
import { compileQuery } from '@noemata/sql/compile/compile_query.ts';
import { LevelTableReplacement } from '@noemata/sql/compile/level_table_replacement.ts';
import { ScalarExpression, ScalarExpressions } from '@noemata/sql/compile/scalar_expressions.ts';
import { classifyTableScalars, type TableScalar } from '@noemata/sql/compile/table_scalars.ts';
import type { ViewSpec, ViewTableSpec, ViewTables } from '@noemata/sql/compile/view_spec.ts';
import { viewBinding } from '@noemata/sql/compile/view_spec.ts';
import { levelNames } from '@noemata/sql/compile/references.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { clickhouseDialect as dialect } from './dialect.ts';

const ROUTE = "SpanAttributes['http.route']";
const METHOD = "SpanAttributes['http.method']";

function expression(sql: string) {
  return dialect.parseExpressionOrThrow(q.uncached, sql);
}

/** The table `otel_traces` with the row scalars `scalars`, and an internal row scalar for each name of `internal`. */
function traces(scalars: Record<string, string>, internal: readonly string[]): ViewTableSpec {
  const declared = new Map<string, TableScalar>([
    ...Object.entries(scalars).map(([name, sql]): [string, TableScalar] => [
      name,
      { body: expression(sql), derived: false, internal: false },
    ]),
    ...internal.map((name): [string, TableScalar] => [
      name,
      { body: q.cached.ident(name), derived: false, internal: true },
    ]),
  ]);
  return {
    ...tableIdentifiers(q.cached, 'otel_traces', 'otel_traces'),
    ...classifyTableScalars(q.cached, 'otel_traces', declared, dialect),
  };
}

function tables(spec: ViewTableSpec): ViewTables {
  return {
    size: 1,
    keys: () => [spec.alias.body][Symbol.iterator](),
    get: (alias) => (alias === spec.alias.body ? spec : undefined),
    declaring: (name) =>
      spec.scalars.has(name) || spec.aggregates.has(name) ? ['otel_traces'] : [],
  };
}

const TABLE = traces({ Operation: 'SpanName', RequestCount: 'count()' }, [
  '__nm_route',
  '__nm_method',
]);

const bindings = new Map([
  ['Slow', viewBinding(q.cached, 'Slow', expression('Duration > 1000'), dialect)],
]);

const VIEW: ViewSpec = {
  tables: tables(TABLE),
  scalars: bindings,
  aggregating: new Set(),
  hidden: new Set(bindings.keys()),
  parameters: {},
  build: testInterning.cached,
};

/** The collection that reads each expression of `columns` (SQL → scalar name) as its scalar. */
function scalarExpressions(columns: Record<string, string>): ScalarExpressions {
  const byKey = new Map<string, ScalarExpression>();
  const kinds = new Set<QueryNode['kind']>();
  for (const [sql, name] of Object.entries(columns)) {
    const read = NodeRead.of(expression(sql));
    const view = read.view();
    const references = levelNames(read.node, dialect.context)!;
    byKey.set(read.structuralKey, new ScalarExpression(name, references));
    kinds.add(view.node.kind);
  }
  return new ScalarExpressions(byKey, kinds);
}

const COLUMNS = scalarExpressions({ [ROUTE]: '__nm_route', [METHOD]: '__nm_method' });

/** The SQL of `sql` compiled with the collection `expressions`, and the scalars the rewrite wrote. */
function compiled(sql: string, expressions: ScalarExpressions = COLUMNS) {
  let replacement: LevelTableReplacement | undefined;
  const node = compileQuery(dialect.parseOrThrow(q.uncached, sql), VIEW, dialect, {
    levelTable: (read) => {
      replacement = new LevelTableReplacement(
        read.table,
        LevelTableReplacement.NO_NAMES,
        LevelTableReplacement.NO_NAMES,
        LevelTableReplacement.NO_KEYS,
        expressions,
      );
      return replacement;
    },
  });
  return { sql: dialect.render(node).sql, read: [...(replacement?.read ?? [])].sort() };
}

/** The level `sql` compiled without a replacement. */
function plain(sql: string): string {
  return dialect.render(compileQuery(dialect.parseOrThrow(q.uncached, sql), VIEW, dialect)).sql;
}

describe('withReplacedExpressions with scalar expressions', () => {
  test('replaces an expression in each clause, inside aggregate calls and as the outermost match', () => {
    const cases = {
      item: `SELECT ${ROUTE} AS route FROM otel_traces`,
      where: `SELECT Operation FROM otel_traces WHERE ${ROUTE} = '/health'`,
      groupBy: `SELECT count() AS n FROM otel_traces GROUP BY ${ROUTE}`,
      having: `SELECT Operation FROM otel_traces GROUP BY Operation, ${ROUTE} HAVING ${ROUTE} != ''`,
      orderBy: `SELECT ${ROUTE} AS route FROM otel_traces ORDER BY lower(${ROUTE})`,
      countIf: `SELECT countIf(${ROUTE} = '/health') AS health FROM otel_traces`,
      argument: `SELECT uniq(${METHOD}) AS methods FROM otel_traces`,
      nested: `SELECT concat(${ROUTE}, ':', ${METHOD}) AS label FROM otel_traces`,
    };
    expect(Object.fromEntries(Object.entries(cases).map(([name, sql]) => [name, compiled(sql)])))
      .toMatchInlineSnapshot(`
      {
        "argument": {
          "read": [
            "__nm_method",
          ],
          "sql": "WITH otel_traces AS (SELECT __nm_method AS __nm_method FROM otel_traces) SELECT * FROM (SELECT uniq(__nm_method) AS methods FROM otel_traces)",
        },
        "countIf": {
          "read": [
            "__nm_route",
          ],
          "sql": "WITH otel_traces AS (SELECT __nm_route AS __nm_route FROM otel_traces WHERE __nm_route = '/health') SELECT * FROM (SELECT countIf(__nm_route = '/health') AS health FROM otel_traces)",
        },
        "groupBy": {
          "read": [
            "__nm_route",
          ],
          "sql": "WITH otel_traces AS (SELECT __nm_route AS __nm_route FROM otel_traces) SELECT * FROM (SELECT count() AS n FROM otel_traces GROUP BY __nm_route)",
        },
        "having": {
          "read": [
            "__nm_route",
          ],
          "sql": "WITH otel_traces AS (SELECT SpanName, SpanName AS Operation, __nm_route AS __nm_route FROM otel_traces) SELECT * FROM (SELECT Operation FROM otel_traces GROUP BY Operation, __nm_route HAVING __nm_route != '')",
        },
        "item": {
          "read": [
            "__nm_route",
          ],
          "sql": "WITH otel_traces AS (SELECT __nm_route AS __nm_route FROM otel_traces) SELECT * FROM (SELECT __nm_route AS route FROM otel_traces)",
        },
        "nested": {
          "read": [
            "__nm_method",
            "__nm_route",
          ],
          "sql": "WITH otel_traces AS (SELECT __nm_route AS __nm_route, __nm_method AS __nm_method FROM otel_traces) SELECT * FROM (SELECT concat(__nm_route, ':', __nm_method) AS label FROM otel_traces)",
        },
        "orderBy": {
          "read": [
            "__nm_route",
          ],
          "sql": "WITH otel_traces AS (SELECT __nm_route AS __nm_route FROM otel_traces) SELECT * FROM (SELECT __nm_route AS route FROM otel_traces ORDER BY lower(__nm_route))",
        },
        "where": {
          "read": [
            "__nm_route",
          ],
          "sql": "WITH otel_traces AS (SELECT SpanName, SpanName AS Operation, __nm_route AS __nm_route FROM otel_traces) SELECT * FROM (SELECT Operation FROM otel_traces WHERE __nm_route = '/health')",
        },
      }
    `);
  });

  test('replaces the outermost match of a collection that holds an expression and its subexpression', () => {
    const outer = `lower(${ROUTE})`;
    expect(
      compiled(
        `SELECT ${outer} AS a, ${ROUTE} AS b FROM otel_traces`,
        scalarExpressions({ [outer]: '__nm_lower', [ROUTE]: '__nm_route' }),
      ),
    ).toMatchInlineSnapshot(`
      {
        "read": [
          "__nm_lower",
          "__nm_route",
        ],
        "sql": "WITH otel_traces AS (SELECT __nm_lower, __nm_route AS __nm_route FROM otel_traces) SELECT * FROM (SELECT __nm_lower AS a, __nm_route AS b FROM otel_traces)",
      }
    `);
  });

  test('replaces every occurrence of a threshold-shaped level that repeats the expression', () => {
    expect(
      compiled(
        `SELECT ${ROUTE} AS route, countIf(${ROUTE} = '/health') / count() AS share
         FROM otel_traces WHERE ${ROUTE} != '' GROUP BY route HAVING count() >= 20 ORDER BY share DESC`,
      ),
    ).toMatchInlineSnapshot(`
      {
        "read": [
          "__nm_route",
        ],
        "sql": "WITH otel_traces AS (SELECT *, __nm_route AS __nm_route FROM otel_traces) SELECT * FROM (SELECT __nm_route AS route, countIf(__nm_route = '/health') / count() AS share FROM otel_traces WHERE __nm_route != '' GROUP BY route HAVING count() >= 20 ORDER BY share DESC)",
      }
    `);
  });

  test('keeps an expression whose names do not read the table, and an expression the rewrite does not enter', () => {
    const cases = {
      alias: `SELECT mapFilter((k, v) -> 1, SpanAttributes) AS SpanAttributes, ${ROUTE} AS route FROM otel_traces`,
      laterClause: `SELECT SpanName AS SpanAttributes FROM otel_traces ORDER BY ${ROUTE}`,
      scalarAlias: `SELECT ${METHOD} AS __nm_route, ${ROUTE} AS route FROM otel_traces`,
      with: `WITH map('http.route', 'x') AS SpanAttributes SELECT ${ROUTE} AS route FROM otel_traces`,
      lambda: `SELECT arrayMap(SpanAttributes -> ${ROUTE}, [SpanAttributes]) AS routes FROM otel_traces`,
      subquery: `SELECT Operation FROM otel_traces WHERE ${ROUTE} IN (SELECT ${ROUTE} FROM otel_traces WHERE Duration > 0)`,
      qualified: `SELECT otel_traces.${ROUTE} AS route FROM otel_traces`,
      bare: 'SELECT SpanAttributes AS attributes FROM otel_traces',
    };
    const binding = compiled(
      'SELECT countIf(Slow AND Duration > 5) AS n FROM otel_traces',
      scalarExpressions({ 'Slow AND Duration > 5': '__nm_slow' }),
    );
    expect({
      ...Object.fromEntries(Object.entries(cases).map(([name, sql]) => [name, compiled(sql)])),
      binding,
    }).toMatchInlineSnapshot(`
      {
        "alias": {
          "read": [],
          "sql": "SELECT mapFilter((k, v) -> 1, SpanAttributes) AS SpanAttributes, SpanAttributes['http.route'] AS route FROM otel_traces",
        },
        "bare": {
          "read": [],
          "sql": "SELECT SpanAttributes AS attributes FROM otel_traces",
        },
        "binding": {
          "read": [],
          "sql": "WITH Duration > 1000 AS Slow SELECT * FROM (SELECT countIf(Slow AND Duration > 5) AS n FROM otel_traces)",
        },
        "lambda": {
          "read": [],
          "sql": "SELECT arrayMap(SpanAttributes -> SpanAttributes['http.route'], [SpanAttributes]) AS routes FROM otel_traces",
        },
        "laterClause": {
          "read": [],
          "sql": "SELECT SpanName AS SpanAttributes FROM otel_traces ORDER BY SpanAttributes['http.route']",
        },
        "qualified": {
          "read": [],
          "sql": "SELECT otel_traces.SpanAttributes['http.route'] AS route FROM otel_traces",
        },
        "scalarAlias": {
          "read": [
            "__nm_method",
          ],
          "sql": "WITH otel_traces AS (SELECT SpanAttributes, __nm_method AS __nm_method FROM otel_traces) SELECT * FROM (SELECT __nm_method AS __nm_route, SpanAttributes['http.route'] AS route FROM otel_traces)",
        },
        "subquery": {
          "read": [
            "__nm_route",
          ],
          "sql": "WITH otel_traces AS (SELECT *, SpanName AS Operation, __nm_route AS __nm_route FROM otel_traces) SELECT * FROM (SELECT Operation FROM otel_traces WHERE __nm_route IN (SELECT SpanAttributes['http.route'] FROM otel_traces WHERE Duration > 0))",
        },
        "with": {
          "read": [],
          "sql": "WITH map('http.route', 'x') AS SpanAttributes SELECT SpanAttributes['http.route'] AS route FROM otel_traces",
        },
      }
    `);
  });

  test('keeps an expression in every clause when an item without an alias or a WITH entry reads it', () => {
    const cases = {
      unaliased: `SELECT ${ROUTE}, count() AS n FROM otel_traces GROUP BY ${ROUTE}`,
      withEntry: `WITH ${ROUTE} AS r SELECT r, count() AS n FROM otel_traces GROUP BY ${ROUTE}`,
      otherKept: `SELECT ${METHOD}, ${ROUTE} AS route FROM otel_traces GROUP BY ${METHOD}, ${ROUTE}`,
    };
    expect(Object.fromEntries(Object.entries(cases).map(([name, sql]) => [name, compiled(sql)])))
      .toMatchInlineSnapshot(`
      {
        "otherKept": {
          "read": [
            "__nm_route",
          ],
          "sql": "WITH otel_traces AS (SELECT SpanAttributes, __nm_route AS __nm_route FROM otel_traces) SELECT * FROM (SELECT SpanAttributes['http.method'], __nm_route AS route FROM otel_traces GROUP BY SpanAttributes['http.method'], __nm_route)",
        },
        "unaliased": {
          "read": [],
          "sql": "SELECT SpanAttributes['http.route'], count() AS n FROM otel_traces GROUP BY SpanAttributes['http.route']",
        },
        "withEntry": {
          "read": [],
          "sql": "WITH SpanAttributes['http.route'] AS r SELECT r, count() AS n FROM otel_traces GROUP BY SpanAttributes['http.route']",
        },
      }
    `);
  });

  test('reads nested expressions alike in every clause when an item without an alias keeps the outer one', () => {
    const inner = `lower(${ROUTE})`;
    const outer = `upper(${inner})`;
    const nested = scalarExpressions({
      [outer]: '__nm_upper',
      [inner]: '__nm_lower',
      [ROUTE]: '__nm_route',
    });
    const cases = {
      unaliased: `SELECT ${inner}, count() AS n FROM otel_traces GROUP BY ${inner}`,
      threeLevels: `SELECT ${outer}, count() AS n FROM otel_traces GROUP BY ${outer}`,
      havingOrderBy: `SELECT ${inner}, count() AS n FROM otel_traces GROUP BY ${inner} HAVING ${inner} != '' ORDER BY ${inner}`,
    };
    expect(
      Object.fromEntries(Object.entries(cases).map(([name, sql]) => [name, compiled(sql, nested)])),
    ).toMatchInlineSnapshot(`
      {
        "havingOrderBy": {
          "read": [],
          "sql": "SELECT lower(SpanAttributes['http.route']), count() AS n FROM otel_traces GROUP BY lower(SpanAttributes['http.route']) HAVING lower(SpanAttributes['http.route']) != '' ORDER BY lower(SpanAttributes['http.route'])",
        },
        "threeLevels": {
          "read": [],
          "sql": "SELECT upper(lower(SpanAttributes['http.route'])), count() AS n FROM otel_traces GROUP BY upper(lower(SpanAttributes['http.route']))",
        },
        "unaliased": {
          "read": [],
          "sql": "SELECT lower(SpanAttributes['http.route']), count() AS n FROM otel_traces GROUP BY lower(SpanAttributes['http.route'])",
        },
      }
    `);
  });

  test('replaces an expression outside aggregate calls of a grouped level only as or inside a group key', () => {
    const lower = `lower(${ROUTE})`;
    const stored = scalarExpressions({ [lower]: '__nm_lower', [ROUTE]: '__nm_route' });
    const cases = {
      innerKey: `SELECT ${lower} AS l, count() AS n FROM otel_traces GROUP BY ${ROUTE}`,
      outerKey: `SELECT ${lower} AS l, count() AS n FROM otel_traces GROUP BY ${lower}`,
      aliasKey: `SELECT ${ROUTE} AS route, ${lower} AS l, count() AS n FROM otel_traces GROUP BY route`,
      positionKey: `SELECT ${lower} AS l, count() AS n FROM otel_traces GROUP BY 1`,
      aggregateArgument: `SELECT count() AS n, uniq(${lower}) AS u FROM otel_traces GROUP BY ${ROUTE}`,
      havingOrderBy: `SELECT ${lower} AS l, count() AS n FROM otel_traces GROUP BY ${ROUTE} HAVING ${lower} != '' ORDER BY ${lower}`,
      insideKey: `SELECT concat(${ROUTE}, 'x') AS c, count() AS n FROM otel_traces GROUP BY concat(${ROUTE}, 'x')`,
      rollup: `SELECT ${lower} AS l, count() AS n FROM otel_traces GROUP BY ${ROUTE} WITH ROLLUP`,
      unaliased: `SELECT ${lower}, count() AS n FROM otel_traces GROUP BY ${ROUTE}`,
      ungrouped: `SELECT ${lower} AS l, ${ROUTE} AS r FROM otel_traces WHERE ${lower} != ''`,
      aggregatesOnly: `SELECT count() AS n, max(${lower}) AS m FROM otel_traces`,
    };
    expect(
      Object.fromEntries(Object.entries(cases).map(([name, sql]) => [name, compiled(sql, stored)])),
    ).toMatchInlineSnapshot(`
      {
        "aggregateArgument": {
          "read": [
            "__nm_lower",
            "__nm_route",
          ],
          "sql": "WITH otel_traces AS (SELECT __nm_lower, __nm_route AS __nm_route FROM otel_traces) SELECT * FROM (SELECT count() AS n, uniq(__nm_lower) AS u FROM otel_traces GROUP BY __nm_route)",
        },
        "aggregatesOnly": {
          "read": [
            "__nm_lower",
          ],
          "sql": "SELECT count() AS n, max(__nm_lower) AS m FROM otel_traces",
        },
        "aliasKey": {
          "read": [
            "__nm_route",
          ],
          "sql": "WITH otel_traces AS (SELECT *, __nm_route AS __nm_route FROM otel_traces) SELECT * FROM (SELECT __nm_route AS route, lower(__nm_route) AS l, count() AS n FROM otel_traces GROUP BY route)",
        },
        "havingOrderBy": {
          "read": [
            "__nm_route",
          ],
          "sql": "WITH otel_traces AS (SELECT __nm_route AS __nm_route FROM otel_traces) SELECT * FROM (SELECT lower(__nm_route) AS l, count() AS n FROM otel_traces GROUP BY __nm_route HAVING lower(__nm_route) != '' ORDER BY lower(__nm_route))",
        },
        "innerKey": {
          "read": [
            "__nm_route",
          ],
          "sql": "WITH otel_traces AS (SELECT __nm_route AS __nm_route FROM otel_traces) SELECT * FROM (SELECT lower(__nm_route) AS l, count() AS n FROM otel_traces GROUP BY __nm_route)",
        },
        "insideKey": {
          "read": [
            "__nm_route",
          ],
          "sql": "WITH otel_traces AS (SELECT __nm_route AS __nm_route FROM otel_traces) SELECT * FROM (SELECT __nm_route || 'x' AS c, count() AS n FROM otel_traces GROUP BY __nm_route || 'x')",
        },
        "outerKey": {
          "read": [
            "__nm_lower",
          ],
          "sql": "SELECT __nm_lower AS l, count() AS n FROM otel_traces GROUP BY __nm_lower",
        },
        "positionKey": {
          "read": [
            "__nm_lower",
          ],
          "sql": "SELECT __nm_lower AS l, count() AS n FROM otel_traces GROUP BY 1",
        },
        "rollup": {
          "read": [
            "__nm_route",
          ],
          "sql": "WITH otel_traces AS (SELECT __nm_route AS __nm_route FROM otel_traces) SELECT * FROM (SELECT lower(__nm_route) AS l, count() AS n FROM otel_traces GROUP BY __nm_route WITH ROLLUP)",
        },
        "unaliased": {
          "read": [],
          "sql": "SELECT lower(SpanAttributes['http.route']), count() AS n FROM otel_traces GROUP BY SpanAttributes['http.route']",
        },
        "ungrouped": {
          "read": [
            "__nm_lower",
            "__nm_route",
          ],
          "sql": "WITH otel_traces AS (SELECT __nm_lower, __nm_route AS __nm_route FROM otel_traces) SELECT * FROM (SELECT __nm_lower AS l, __nm_route AS r FROM otel_traces WHERE __nm_lower != '')",
        },
      }
    `);
  });

  test('returns the level when no expression matches, and compiles as without a replacement', () => {
    const sql = `SELECT Operation, count() AS n FROM otel_traces WHERE Duration > 5 GROUP BY Operation`;
    expect(compiled(sql)).toEqual({ sql: plain(sql), read: [] });
    expect(compiled(sql, ScalarExpressions.NONE)).toEqual({ sql: plain(sql), read: [] });
  });
});

describe('internal row scalars', () => {
  test('a level that selects every column projects no internal scalar it does not read', () => {
    expect({
      star: plain('SELECT * FROM otel_traces'),
      read: plain('SELECT *, __nm_route AS route FROM otel_traces'),
    }).toMatchInlineSnapshot(`
      {
        "read": "WITH otel_traces AS (SELECT *, SpanName AS Operation, __nm_route AS __nm_route FROM otel_traces) SELECT * FROM (SELECT *, __nm_route AS route FROM otel_traces)",
        "star": "WITH otel_traces AS (SELECT *, SpanName AS Operation FROM otel_traces) SELECT * FROM (SELECT * FROM otel_traces)",
      }
    `);
  });
});
