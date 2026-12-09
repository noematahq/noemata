import { describe, expect, it } from 'vitest';
import { prependMissingGroupByDimensions } from '@noemata/sql/prepend_group_by_dimensions.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import type { QueryNode, QuerySelectNode } from '@noemata/sql/query_node.ts';
import type { Query, QueryFragmentObject } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { q } from '@noemata/sql/query_node.ts';
import {
  AliasCapturesPhysicalTableError,
  AliasShadowsCommonExpressionError,
  ConflictingCommonExpressionError,
} from '@noemata/sql/compile/compile_errors.ts';
import { buildView, paramBinding, scalarBinding, tableBinding } from '../testing/view_fixtures.ts';
import type { LoweredParameterizedViewNode } from '../view/model/parameterized_view_node.ts';
import { compileView } from '../testing/compile_view.ts';

/** A raw statement as the compiler receives it: parsed at the boundary. */
function parsed(query: Query): QueryNode {
  const fragment = toFragmentObject(query);
  return testDialect.parseOrThrow(q.uncached, fragment.sql, fragment.parameters);
}

/** A statement as a nested compile level: its select carrying a render context of its own. */
function level(sql: string): QuerySelectNode {
  const node = parsed(sql);
  if (!(node.kind === 'select')) {
    throw new Error('expected a select');
  }
  return q.uncached.select({ ...node.body, context: { timezone: 'UTC' } });
}

/**
 * Substitute `{name:Identifier}`-style parameter placeholders inline so
 * tests can assert on the post-binding SQL directly. The compiler emits
 * identifiers as parameters (each placeholder + parameter pair gets
 * resolved when the fragment hits ClickHouse); without substitution
 * every assertion has to thread parameter names too.
 */
function resolveIdentifiers(result: QueryFragmentObject): string {
  let sql = result.sql;
  for (const [name, value] of Object.entries(result.parameters ?? {})) {
    sql = sql.replaceAll(`{${name}:Identifier}`, String(value));
  }
  return sql;
}

function compileResolved(query: string, view: LoweredParameterizedViewNode): string {
  return resolveIdentifiers(compileView(parsed(query), view, { fusion: true }));
}

describe('compileCommonExpressions', () => {
  it('returns the query unchanged when the view has no tables', () => {
    const view = buildView({});
    const result = compileView(parsed('SELECT 1'), view, { fusion: true });
    expect(result).toEqual({ sql: 'SELECT 1', placeholders: [] });
    expect(resolveIdentifiers(result)).toMatchInlineSnapshot(`"SELECT 1"`);
  });

  it('fuses a bare `SELECT * FROM <table>` into a single level (no WITH, no wrap)', () => {
    // The query produces exactly the table's own columns, so it collapses into
    // the table projection — no CTE, no derived-table wrap. The prune pass that
    // keeps ClickHouse's analyzer off the super-linear nested-`SELECT *` path.
    const view = buildView({ tables: { spans: tableBinding() } });
    const sql = compileResolved('SELECT * FROM spans', view);
    expect(sql).toBe('SELECT * FROM spans');
    expect(sql).toMatchInlineSnapshot(`"SELECT * FROM spans"`);
  });

  it('emits a WITH prefix for a non-passthrough query over a scalar-bearing table', () => {
    const view = buildView({ tables: { spans: tableBinding({ scalars: { Model: 'm' } }) } });
    const sql = compileResolved('SELECT Model FROM spans', view);
    expect(sql.startsWith('WITH ')).toBe(true);
    expect(sql).toContain('SELECT Model FROM spans');
    expect(sql).toMatchInlineSnapshot(`"WITH m AS Model SELECT Model FROM spans"`);
  });

  it('keeps the CTE of a declared table under `*`, and fuses a query that names its columns', () => {
    const view = buildView({
      tables: {
        spans: tableBinding({
          declaredColumns: { TraceId: 'String', Duration: 'UInt64' },
          scalars: { Slow: 'Duration > 1000' },
        }),
      },
    });
    expect({
      star: compileResolved('SELECT * FROM spans WHERE Duration > 5', view),
      named: compileResolved('SELECT TraceId, Slow FROM spans', view),
    }).toMatchInlineSnapshot(`
      {
        "named": "WITH Duration > 1000 AS Slow SELECT TraceId, Slow FROM spans",
        "star": "WITH spans AS (SELECT TraceId, Duration, Duration > 1000 AS Slow FROM spans) SELECT * FROM spans WHERE Duration > 5",
      }
    `);
  });

  it('emits a top-level scalar binding as a CSE before the original query', () => {
    const view = buildView({
      tables: { spans: tableBinding() },
      bindings: { Total: scalarBinding('count()') },
    });
    const sql = compileResolved('SELECT Total FROM spans', view);
    // Aliases are emitted as quoted identifiers.
    expect(sql).toContain('count() AS Total');
    expect(sql).toContain('SELECT Total FROM spans');
    expect(sql).toMatchInlineSnapshot(
      `"WITH count() AS Total SELECT * FROM (SELECT Total FROM spans)"`,
    );
  });

  it('promotes an aggregate per-table scalar to a top-level CSE', () => {
    // `Total` is defined under spans; its transitive classification is
    // aggregate, so it cannot live inside the table CTE projection.
    const view = buildView({
      tables: { spans: tableBinding({ scalars: { Total: 'count()' } }) },
    });
    const sql = compileResolved('SELECT Total FROM spans', view);
    expect(sql).toContain('count() AS Total');
    expect(sql).toMatchInlineSnapshot(
      `"WITH count() AS Total SELECT * FROM (SELECT Total FROM spans)"`,
    );
  });

  // (Non-aggregate scalars embedded inside a kept table CTE are covered by the
  // CSE-lifting describe's "does NOT lift across a JOIN" case.)

  it('promotes a transitively-aggregating scalar to top-level even when its expression is per-row', () => {
    // `Hit` arithmetic is per-row, but it depends on `Read` which is
    // aggregate — transitive classification bumps Hit to aggregate, so
    // it must live as a top-level CSE rather than embedded in the CTE.
    const view = buildView({
      tables: {
        m: tableBinding({
          scalars: {
            Read: 'sumIf(Value, x = 1)',
            Total: 'sumIf(Value, x = 2)',
            Hit: 'Read / nullif(Total + Read, 0)',
          },
        }),
      },
    });
    const sql = compileResolved('SELECT Hit FROM m', view);
    // Hit must surface as a top-level CSE (matched outside any `"m" AS (...)`).
    const csePart = sql.replace(/"m" AS \([^)]*\)/g, '');
    expect(csePart).toContain('AS Hit');
    expect(sql).toMatchInlineSnapshot(
      `"WITH sumIf(Value, x = 1) AS Read, sumIf(Value, x = 2) AS Total, Read / nullif(Total + Read, 0) AS Hit, m AS (SELECT * FROM m WHERE x = 1 OR x = 2) SELECT * FROM (SELECT Hit FROM m)"`,
    );
  });

  it('preserves query parameters and merges them with binding parameters', () => {
    const view = buildView({
      tables: { spans: tableBinding() },
      bindings: { Total: scalarBinding('count()') },
    });
    const result = compileView(
      parsed({ sql: 'SELECT * FROM spans WHERE name = {n:String}', parameters: { n: 'test' } }),
      view,
      { fusion: true },
    );
    expect(result.parameters).toMatchObject({ qp0: 'test' });
    // The bare `SELECT * FROM spans WHERE …` fuses via `generate`, which
    // space-normalises the placeholder to `{qp0: String}` (CH-accepted).
    expect(result.sql).toMatch(/WHERE name = \{qp0:\s*String\}/);
    expect(resolveIdentifiers(result)).toMatchInlineSnapshot(
      `"SELECT * FROM spans WHERE name = {qp0:String}"`,
    );
  });

  describe('param availability', () => {
    it('offers a { param } value to an author-written view WHERE placeholder', () => {
      // A `disable_auto_scope` table carries a hand-written `{ServiceName:String}`
      // in its WHERE but no auto-WHERE. The `{ param }` binding makes the value
      // available so the placeholder binds — the compiler adds no predicate of
      // its own.
      const view = buildView({
        tables: { spans: tableBinding({ where: 'ServiceName = {ServiceName:String}' }) },
        bindings: { ServiceName: paramBinding('checkout') },
      });
      const result = compileView(parsed('SELECT * FROM spans'), view, { fusion: true });
      expect(result.sql).toContain('WHERE ServiceName = {ServiceName:String}');
      expect(result.parameters).toMatchObject({ ServiceName: 'checkout' });
      expect(resolveIdentifiers(result)).toMatchInlineSnapshot(
        `"SELECT * FROM spans WHERE ServiceName = {ServiceName:String}"`,
      );
    });

    it('offers a { param } value to a placeholder in the user query', () => {
      const view = buildView({
        tables: { spans: tableBinding() },
        bindings: { ServiceName: paramBinding('checkout') },
      });
      const result = compileView(
        parsed('SELECT * FROM spans WHERE ServiceName = {ServiceName:String}'),
        view,
        { fusion: true },
      );
      expect(result.parameters).toMatchObject({ ServiceName: 'checkout' });
      expect(resolveIdentifiers(result)).toMatchInlineSnapshot(
        `"SELECT * FROM spans WHERE ServiceName = {ServiceName:String}"`,
      );
    });

    it('does not register a { param } as a CSE and does not hide a same-named scalar', () => {
      // The param lives in the placeholder namespace: it emits no CSE of its
      // own, and must not be added to the CSE `hide` set — a same-named
      // aggregate table scalar still promotes to a top-level CSE.
      const view = buildView({
        tables: { spans: tableBinding({ scalars: { ServiceName: 'count()' } }) },
        bindings: { ServiceName: paramBinding('checkout') },
      });
      const sql = compileResolved('SELECT ServiceName FROM spans', view);
      expect(sql).toContain('count() AS ServiceName');
      expect(sql).toMatchInlineSnapshot(
        `"WITH count() AS ServiceName SELECT * FROM (SELECT ServiceName FROM spans)"`,
      );
    });
  });

  it('embeds a table binding WHERE node into the table CTE and merges its parameters', () => {
    const view = buildView({
      tables: {
        spans: tableBinding({ where: { sql: 'svc = {s:String}', parameters: { s: 'web' } } }),
      },
    });
    const result = compileView(parsed('SELECT * FROM spans'), view, { fusion: true });
    // The binding's (parenthesised) WHERE node is appended to the clause-free
    // table-CTE body, and its parameter merges alongside the {table:Identifier}.
    expect(result.sql).toContain('WHERE svc = {qp0:String}');
    expect(result.parameters).toMatchObject({ qp0: 'web' });
    expect(resolveIdentifiers(result)).toMatchInlineSnapshot(
      `"SELECT * FROM spans WHERE svc = {qp0:String}"`,
    );
  });

  it('renders multiple top-level scalar bindings inside the WITH list', () => {
    const view = buildView({
      tables: { spans: tableBinding() },
      bindings: {
        A: scalarBinding('count()'),
        B: scalarBinding('sum(x)'),
      },
    });
    const sql = compileResolved('SELECT A, B FROM spans', view);
    expect(sql).toContain('count() AS A');
    expect(sql).toContain('sum(x) AS B');
    expect(sql).toMatchInlineSnapshot(
      `"WITH count() AS A, sum(x) AS B SELECT * FROM (SELECT A, B FROM spans)"`,
    );
  });

  it('emits a CTE for each referenced table that contributes scalars/WHERE', () => {
    const view = buildView({
      tables: {
        a: tableBinding({ scalars: { ax: 'x' } }),
        b: tableBinding({ scalars: { by: 'y' } }),
      },
    });
    // Both scalars are referenced, so both tables keep a non-no-op CTE.
    const sql = compileResolved('SELECT ax, by FROM a, b', view);
    expect(sql).toContain('a AS (');
    expect(sql).toContain('b AS (');
    expect(sql).toMatchInlineSnapshot(
      `"WITH a AS (SELECT *, x AS ax FROM a), b AS (SELECT *, y AS \`by\` FROM b) SELECT ax, \`by\` FROM a CROSS JOIN b"`,
    );
  });

  describe('derived-table wrap of the user query', () => {
    // The wrap exists only to scope a user query's own top-level `WITH` — two
    // `WITH`s at the same lexical level are a SQL syntax error. It is applied
    // conditionally: a query with a top-level `WITH` is wrapped; a plain query
    // is inlined; a bare `SELECT * FROM <table>` is fused.

    it('hoists a user WITH into the view WITH when their names do not collide', () => {
      // A scalar makes the `spans` CTE load-bearing, so the view's WITH is
      // present; the user's CTE joins it after the view's entries, where its
      // `FROM spans` resolves to the view CTE.
      const view = buildView({ tables: { spans: tableBinding({ scalars: { Model: 'm' } }) } });
      const sql = compileResolved(
        'WITH my_cte AS (SELECT * FROM spans) SELECT * FROM my_cte',
        view,
      );
      expect(sql).toMatchInlineSnapshot(
        `"WITH spans AS (SELECT *, m AS Model FROM spans), my_cte AS (SELECT * FROM spans) SELECT * FROM my_cte"`,
      );
    });

    it('wraps a user WITH-query whose CTE name a view entry already binds', () => {
      // Two `WITH`s at one lexical level is a syntax error, and the user's
      // `spans` cannot join a WITH that already binds `spans`; the derived
      // table scopes it.
      const view = buildView({ tables: { spans: tableBinding({ scalars: { Model: 'm' } }) } });
      const sql = compileResolved('WITH spans AS (SELECT 1 AS x) SELECT * FROM spans', view);
      const wrapIndex = sql.indexOf('SELECT * FROM (');
      expect(wrapIndex).toBeGreaterThan(0);
      expect(sql.indexOf('WITH spans AS (SELECT 1')).toBeGreaterThan(wrapIndex);
    });

    it('inlines a structured query without its own WITH — no derived-table wrap', () => {
      const view = buildView({ tables: { spans: tableBinding({ scalars: { Model: 'm' } }) } });
      const node = structuredQueryToNode({ select: ['Model'], from: 'spans' });
      const sql = resolveIdentifiers(compileView(node, view, { fusion: true }));
      expect(sql.startsWith('WITH ')).toBe(true);
      expect(sql).not.toContain('SELECT * FROM (');
      expect(sql).toContain('SELECT Model FROM spans');
      expect(sql).toMatchInlineSnapshot(`"WITH m AS Model SELECT Model FROM spans"`);
    });

    it('inlines a structured join without its own WITH — no derived-table wrap', () => {
      // A join is multi-table but carries no top-level WITH, so it needs no wrap.
      // The view scalar referenced in `on` injects as a CSE around the inlined
      // join — one `SELECT *` level leaner than a wrap, matching the raw path.
      const view = buildView({
        tables: { spans: tableBinding({ scalars: { Model: 'm' } }), logs: tableBinding() },
      });
      const node = structuredQueryToNode({
        from: 'spans',
        as: 's',
        inner_join: { from: 'logs', as: 'l', on: "s.id = l.id AND Model = 'gpt'" },
      });
      const sql = resolveIdentifiers(compileView(node, view, { fusion: true }));
      expect(sql.startsWith('WITH ')).toBe(true);
      expect(sql).not.toContain('SELECT * FROM (');
      expect(sql).toMatchInlineSnapshot(
        `"WITH spans AS (SELECT *, m AS Model FROM spans) SELECT * FROM spans AS s INNER JOIN logs AS l ON s.id = l.id AND Model = 'gpt'"`,
      );
    });

    it('throws when a structured output alias shadows a view scalar CSE', () => {
      // The view promotes `Throughput` to a top-level CSE (`count()`); a
      // structured query re-aliasing it would bind `Throughput` twice at one
      // level. Rejected with a clear error rather than ClickHouse's opaque one.
      const view = buildView({
        tables: { spans: tableBinding({ scalars: { Throughput: 'count()' } }) },
      });
      expect(() =>
        compileView(
          structuredQueryToNode({ select: [{ as: { Throughput: 'count() / 2' } }], from: 'spans' }),
          view,
          { fusion: true },
        ),
      ).toThrow(AliasShadowsCommonExpressionError);
    });

    it('throws identically when a raw output alias shadows a view scalar CSE', () => {
      // The raw form of the same query is rejected the same way — structured and
      // raw behave identically, so authors hit one consistent error.
      const view = buildView({
        tables: { spans: tableBinding({ scalars: { Throughput: 'count()' } }) },
      });
      expect(() =>
        compileView(parsed('SELECT count() / 2 AS Throughput FROM spans'), view, { fusion: true }),
      ).toThrow(AliasShadowsCommonExpressionError);
    });

    it('does not flag an output alias that matches no view scalar', () => {
      const view = buildView({
        tables: { spans: tableBinding({ scalars: { Throughput: 'count()' } }) },
      });
      // A throw would fail the compile below, so this also asserts "does not flag".
      const sql = compileResolved('SELECT count() / 2 AS RequestRate FROM spans', view);
      expect(sql).toMatchInlineSnapshot(`"SELECT count() / 2 AS RequestRate FROM spans"`);
    });

    it('does not flag a bare reference to a view scalar (not a redefinition)', () => {
      const view = buildView({
        tables: { spans: tableBinding({ scalars: { Throughput: 'count()' } }) },
      });
      const sql = resolveIdentifiers(
        compileView(structuredQueryToNode({ select: ['Throughput'], from: 'spans' }), view, {
          fusion: true,
        }),
      );
      expect(sql).toMatchInlineSnapshot(
        `"WITH count() AS Throughput SELECT * FROM (SELECT Throughput FROM spans)"`,
      );
    });

    it('preserves user-query parameters through the wrap', () => {
      const view = buildView({ tables: { spans: tableBinding() } });
      const result = compileView(
        parsed({
          sql: 'WITH t AS (SELECT * FROM spans WHERE name = {n:String}) SELECT * FROM t',
          parameters: { n: 'test' },
        }),
        view,
        { fusion: true },
      );
      expect(result.parameters).toMatchObject({ qp0: 'test' });
      expect(result.sql).toContain('{qp0:String}');
      expect(resolveIdentifiers(result)).toMatchInlineSnapshot(
        `"WITH t AS (SELECT * FROM spans WHERE name = {qp0:String}) SELECT * FROM t"`,
      );
    });
  });

  describe('pruning unreferenced common expressions', () => {
    it('drops everything for a table the query never references', () => {
      const view = buildView({
        tables: {
          a: tableBinding({ scalars: { ax: 'x' } }),
          b: tableBinding({ scalars: { by: 'y' } }),
        },
      });
      // `a` is the single FROM table, so its `ax` scalar is CSE-lifted; `b` is
      // never referenced, so nothing of it (CTE or scalar) is emitted.
      const sql = compileResolved('SELECT ax FROM a', view);
      expect(sql).toContain('AS ax');
      expect(sql).not.toContain('b AS (');
      expect(sql).not.toContain('by');
      expect(sql).toMatchInlineSnapshot(`"WITH x AS ax SELECT ax FROM a"`);
    });

    it('drops a top-level scalar CSE the query never references', () => {
      const view = buildView({
        tables: { spans: tableBinding() },
        bindings: { Used: scalarBinding('count()'), Unused: scalarBinding('sum(x)') },
      });
      const sql = compileResolved('SELECT Used FROM spans', view);
      expect(sql).toContain('count() AS Used');
      expect(sql).not.toContain('AS Unused');
      expect(sql).toMatchInlineSnapshot(
        `"WITH count() AS Used SELECT * FROM (SELECT Used FROM spans)"`,
      );
    });

    it('keeps a CSE referenced only via a structural identifier node', () => {
      // `Total` is named through `q.uncached.ident('Total')` — carried as data on the
      // node, not text the pruner has to tokenize.
      const view = buildView({
        tables: { spans: tableBinding() },
        bindings: { Total: scalarBinding('count()') },
      });
      const node = q.uncached.select({
        items: [q.uncached.selectStar()],
        from: q.uncached.ident('spans'),
        order_by: [q.uncached.sort(q.uncached.ident('Total'), { direction: { desc: {} } })],
      });
      const sql = resolveIdentifiers(compileView(node, view, { fusion: true }));
      expect(sql).toContain('count() AS Total');
      expect(sql).toMatchInlineSnapshot(
        `"WITH count() AS Total SELECT * FROM (SELECT * FROM spans ORDER BY Total DESC)"`,
      );
    });

    it('keeps a CSE referenced only by a table predicate with unknown source ownership', () => {
      const view = buildView({
        tables: { spans: tableBinding({ where: 'Timestamp > Threshold' }) },
        bindings: { Threshold: scalarBinding('now() - INTERVAL 1 HOUR') },
      });
      const sql = compileResolved('SELECT * FROM spans', view);
      expect(sql).toContain('AS Threshold');
      expect(sql).toContain('SELECT * FROM spans WHERE');
      expect(sql).toContain('spans AS (');
      expect(sql).toMatchInlineSnapshot(
        `"WITH now() - INTERVAL 1 HOUR AS Threshold, spans AS (SELECT * FROM spans WHERE Timestamp > Threshold) SELECT * FROM (SELECT * FROM spans)"`,
      );
    });

    it('emits no WITH clause when nothing is referenced', () => {
      const view = buildView({
        tables: { spans: tableBinding() },
        bindings: { Total: scalarBinding('count()') },
      });
      const result = compileView(parsed('SELECT 1'), view, { fusion: true });
      expect(result.sql).toBe('SELECT 1');
      expect(resolveIdentifiers(result)).toMatchInlineSnapshot(`"SELECT 1"`);
    });

    it('keeps a schema-qualified table CTE referenced by raw SQL — (here it fuses, no CTE)', () => {
      // Sanity: a bare `SELECT * FROM mydb.spans` fuses (no CTE) — covered in
      // depth by the single-level fusion suite below.
      const view = buildView({
        tables: { 'mydb.spans': tableBinding({ scalars: { Model: "Attributes['model']" } }) },
      });
      const sql = compileResolved('SELECT * FROM mydb.spans', view);
      expect(sql).toContain("Attributes['model'] AS Model");
      expect(sql).not.toContain('SELECT * FROM (');
      expect(sql).toMatchInlineSnapshot(`"SELECT *, Attributes['model'] AS Model FROM mydb.spans"`);
    });
  });

  describe('cross-table aggregate scoping (combined views)', () => {
    // Mirrors @opentelemetry/views/combined: the sum table's `Sum` scalar
    // (`sum(Value)`) shares its name with the histogram TABLE's physical `Sum`
    // column, which the histogram's own aggregates read. Only the tables a
    // query references may promote aggregates, or the emitted `WITH sum(Value)
    // AS Sum` shadows the physical column inside the histogram query and fails
    // with "Unknown identifier `Value`".
    const combinedMetricsView = () =>
      buildView({
        tables: {
          metrics_sum: tableBinding({ table: 'otel_metrics_sum', scalars: { Sum: 'sum(Value)' } }),
          metrics_histogram: tableBinding({
            table: 'otel_metrics_histogram',
            scalars: { HistAvg: 'sum(Sum) / nullif(sum(Count), 0)' },
          }),
        },
      });

    it("never emits an unreferenced table's aggregate into a single-table query (raw)", () => {
      const sql = compileResolved('SELECT HistAvg FROM metrics_histogram', combinedMetricsView());
      // `Sum` inside HistAvg must stay the histogram's physical column — the
      // sum table's `sum(Value) AS Sum` CSE must not ride along.
      expect(sql).not.toContain('sum(Value)');
      expect(sql).toMatchInlineSnapshot(
        `"WITH sum(Sum) / nullif(sum(Count), 0) AS HistAvg, metrics_histogram AS (SELECT * FROM otel_metrics_histogram) SELECT * FROM (SELECT HistAvg FROM metrics_histogram)"`,
      );
    });

    it("never emits an unreferenced table's aggregate into a single-table query (structured)", () => {
      const sql = resolveIdentifiers(
        compileView(
          structuredQueryToNode({ select: ['HistAvg'], from: 'metrics_histogram' }),
          combinedMetricsView(),
          { fusion: true },
        ),
      );
      expect(sql).not.toContain('sum(Value)');
      expect(sql).toMatchInlineSnapshot(
        `"WITH sum(Sum) / nullif(sum(Count), 0) AS HistAvg, metrics_histogram AS (SELECT * FROM otel_metrics_histogram) SELECT * FROM (SELECT HistAvg FROM metrics_histogram)"`,
      );
    });

    it('still promotes the aggregate for a query that reads its own table', () => {
      const sql = compileResolved('SELECT Sum FROM metrics_sum', combinedMetricsView());
      expect(sql).toMatchInlineSnapshot(
        `"WITH sum(Value) AS Sum, metrics_sum AS (SELECT * FROM otel_metrics_sum) SELECT * FROM (SELECT Sum FROM metrics_sum)"`,
      );
    });

    it("keeps a fused passthrough clean of other tables' aggregates (WHERE names the physical column)", () => {
      const sql = compileResolved(
        'SELECT * FROM metrics_histogram WHERE Sum > 0',
        combinedMetricsView(),
      );
      expect(sql).not.toContain('sum(Value)');
      expect(sql).toMatchInlineSnapshot(`"SELECT * FROM otel_metrics_histogram WHERE Sum > 0"`);
    });

    it("allows an output alias matching an unreferenced table's scalar", () => {
      // Previously threw AliasShadowsCommonExpressionError: the sum table's
      // `Sum` was a candidate for every query, whatever it read.
      const sql = compileResolved(
        'SELECT max(Count) AS Sum FROM metrics_histogram',
        combinedMetricsView(),
      );
      expect(sql).toMatchInlineSnapshot(`"SELECT max(Count) AS Sum FROM otel_metrics_histogram"`);
    });

    it("still rejects an alias that shadows a referenced table's scalar", () => {
      expect(() =>
        compileResolved('SELECT max(Value) AS Sum FROM metrics_sum', combinedMetricsView()),
      ).toThrow(AliasShadowsCommonExpressionError);
    });

    it('emits identically-defined same-name aggregates once when a query reads both tables', () => {
      const view = buildView({
        tables: {
          a: tableBinding({ scalars: { Total: 'sum(V)' } }),
          b: tableBinding({ scalars: { Total: 'sum(V)' } }),
        },
      });
      const sql = compileResolved('SELECT Total FROM a INNER JOIN b USING (id)', view);
      expect(sql.match(/AS Total\b/g)).toHaveLength(1);
      expect(sql).toMatchInlineSnapshot(
        `"WITH sum(V) AS Total SELECT * FROM (SELECT Total FROM a INNER JOIN b USING (id))"`,
      );
    });

    it('rejects conflicting same-name aggregates when a query reads both tables', () => {
      const view = buildView({
        tables: {
          a: tableBinding({ scalars: { Total: 'sum(X)' } }),
          b: tableBinding({ scalars: { Total: 'sum(Y)' } }),
        },
      });
      expect(() => compileResolved('SELECT Total FROM a INNER JOIN b USING (id)', view)).toThrow(
        ConflictingCommonExpressionError,
      );
    });

    it("excludes a sibling table's aggregate named only in a subquery filter", () => {
      // The outer query reads only the histogram; otel_metrics_sum appears
      // solely inside a WHERE subquery — a separate scope. Its `sum(Value) AS
      // Sum` must NOT be promoted, or it shadows the histogram's physical `Sum`
      // column and ClickHouse fails with "Unknown identifier `Value`". Scoping
      // to the outer FROM table (not a token scan of the whole query) is what
      // keeps the subquery mention from counting.
      const sql = compileResolved(
        'SELECT HistAvg FROM metrics_histogram WHERE MetricName IN (SELECT MetricName FROM metrics_sum)',
        combinedMetricsView(),
      );
      expect(sql).not.toContain('sum(Value)');
      expect(sql).toContain('sum(Sum) / nullif(sum(Count), 0) AS HistAvg');
    });

    it('does not throw when a sibling table defines a conflicting same-name scalar (single-table read)', () => {
      // Tables a and b both define `Total` with DIFFERENT expressions. Reading
      // `a` alone promotes only a's `Total` — b's never becomes a candidate — so
      // the conflict cannot arise. (A JOIN over both would throw; see above.)
      const view = buildView({
        tables: {
          a: tableBinding({ scalars: { Total: 'sum(X)' } }),
          b: tableBinding({ scalars: { Total: 'sum(Y)' } }),
        },
      });
      const sql = compileResolved('SELECT Total FROM a', view);
      expect(sql).toMatchInlineSnapshot(
        `"WITH sum(X) AS Total SELECT * FROM (SELECT Total FROM a)"`,
      );
    });
  });

  describe('table-CTE scoping (nested levels + capture guard)', () => {
    // The table-CTE companion of the aggregate scoping above. This is the
    // capture pair the semantic-alias convention retires: a defaulted alias
    // `otel_metrics_sum` (name == physical table) beside the renaming alias
    // `host_process_metrics` whose physical table IS `otel_metrics_sum`.
    // Shipped packs no longer form it — the @otel_collector host view now
    // imports the semantic `metrics_sum` alias — but a user-authored view
    // still can, so the compiler must guard it: ClickHouse resolves a
    // top-level `WITH <name> AS (…)` inside sibling CTE bodies and subqueries,
    // so emitting the defaulted alias's CTE next to anything that reads the
    // physical `otel_metrics_sum` captures that reference and silently ANDs
    // the two ServiceName filters — zero rows, no error.
    const hostView = () =>
      buildView({
        tables: {
          otel_metrics_sum: tableBinding({ where: "ServiceName = 'otelcol-contrib'" }),
          host_process_metrics: tableBinding({
            table: 'otel_metrics_sum',
            where: "ServiceName = 'hostmetrics'",
          }),
        },
      });

    it('a single-table query over the renaming alias collapses to the physical relation', () => {
      // The collapse rewrites `FROM host_process_metrics` to the physical
      // table and folds the alias's WHERE in — no CTE at all, so the sibling
      // pair never lands in one WITH.
      const sql = compileResolved('SELECT MetricName FROM host_process_metrics', hostView());
      expect(sql).not.toContain('otel_metrics_sum AS (');
      expect(sql).toMatchInlineSnapshot(
        `"SELECT MetricName FROM otel_metrics_sum WHERE ServiceName = 'hostmetrics'"`,
      );
    });

    it('re-emits no view prelude around a nested level (the pagination-count shape)', () => {
      // A nested query level (pagination `count()`, a stacked `@expr/query`)
      // is a select carrying its own context. It reads `host_process_metrics`,
      // whose CTE names the physical `otel_metrics_sum` — the same name as the
      // scoped sibling alias — but the level compiles inside its own WITH and
      // references nothing at the outer level, so the outer compile emits no
      // `WITH` at all. Re-emitting the sibling `otel_metrics_sum` CTE at the
      // outer level captured the inner physical FROM and returned zero rows.
      const view = hostView();
      const outer = compileView(
        structuredQueryToNode({
          select: [{ as: { __total: 'count()' } }],
          from: level('SELECT MetricName FROM host_process_metrics'),
        }),
        view,
        { fusion: true },
      );
      expect(resolveIdentifiers(outer)).toMatchInlineSnapshot(
        `"SELECT count() AS __total FROM (WITH host_process_metrics AS (SELECT MetricName, ServiceName FROM otel_metrics_sum WHERE ServiceName = 'hostmetrics') SELECT * FROM (SELECT MetricName FROM host_process_metrics))"`,
      );
    });

    it('refuses a query that reaches both the renaming alias and its captured sibling', () => {
      // Both CTEs in one WITH is guaranteed-wrong SQL (the sibling captures the
      // renaming alias's physical FROM), so the compiler throws instead of
      // silently emitting a zero-row query. Inherent to ClickHouse's global
      // WITH resolution — restructure or rename to express this.
      expect(() =>
        compileResolved(
          'SELECT a.MetricName FROM host_process_metrics a INNER JOIN otel_metrics_sum b ON a.MetricName = b.MetricName',
          hostView(),
        ),
      ).toThrow(AliasCapturesPhysicalTableError);
    });

    it('refuses an UN-sealed embedding of a kept-CTE compiled query (token scan reaches both names)', () => {
      // Embedding compiled SQL as a plain raw fragment (the pre-`sealed`
      // wrapper behaviour) makes the token scan count the inner text's names
      // as references. An inner whose alias CTE was KEPT (its own `WITH` makes
      // it a wrap, so the collapse never runs) mentions both sibling names, so
      // both CTEs are kept and the capture guard turns what used to be silent
      // zero rows into a loud error — the `sealed` path above is the correct
      // way to nest a compiled level.
      const view = hostView();
      const inner = compileView(
        parsed('WITH probe AS (SELECT 1) SELECT MetricName FROM host_process_metrics'),
        view,
        { fusion: true },
      );
      expect(() =>
        compileView(
          structuredQueryToNode({
            select: [{ as: { __total: 'count()' } }],
            from: q.uncached.syntax.relation({
              sql: `(${inner.sql})`,
              parameters: inner.parameters,
            }),
          }),
          view,
          { fusion: true },
        ),
      ).toThrow(AliasCapturesPhysicalTableError);
    });

    it('an UN-sealed embedding of a COLLAPSED query stays silent (residual — seal nested levels)', () => {
      // A collapsed inner query reads the physical table bare, so its text no
      // longer mentions the renaming alias — the outer token scan keeps only
      // the scoped sibling's CTE, which then captures the inner's physical
      // FROM at runtime (both filters AND — zero rows) with nothing for the
      // guard to see. Same family as the cross-level dual-read residual: an
      // un-sealed embed re-opens the inner text to the outer WITH scope, and
      // `sealed` is the contract for nesting a compiled level.
      const view = hostView();
      const inner = compileView(parsed('SELECT MetricName FROM host_process_metrics'), view, {
        fusion: true,
      });
      const outer = compileView(
        structuredQueryToNode({
          select: [{ as: { __total: 'count()' } }],
          from: q.uncached.syntax.relation({ sql: `(${inner.sql})`, parameters: inner.parameters }),
        }),
        view,
        { fusion: true },
      );
      expect(resolveIdentifiers(outer)).toMatchInlineSnapshot(
        `"WITH otel_metrics_sum AS (SELECT * FROM otel_metrics_sum WHERE ServiceName = 'otelcol-contrib') SELECT count() AS __total FROM (SELECT MetricName FROM otel_metrics_sum WHERE ServiceName = 'hostmetrics')"`,
      );
    });

    it('masks a nested level for the dynamic-columns walk (no outer scalar pinning)', () => {
      // The nested level expands `SELECT *` over `m` and pins `m`'s scalars
      // during its own compile. The outer walk does not include `Base`.
      const view = buildView({
        tables: { m: tableBinding({ scalars: { R: 'Base + x' } }) },
        bindings: { Base: scalarBinding('1 + 1') },
      });
      const outer = compileView(
        structuredQueryToNode({
          select: [{ as: { __total: 'count()' } }],
          from: level('SELECT * FROM m'),
        }),
        view,
        { fusion: true },
      );
      expect(resolveIdentifiers(outer)).toMatchInlineSnapshot(
        `"SELECT count() AS __total FROM (WITH 1 + 1 AS Base, m AS (SELECT *, Base + x AS R FROM m) SELECT * FROM (SELECT * FROM m))"`,
      );
    });

    it('keeps a genuine outer `*` dynamic (the mask hides only the nested level)', () => {
      // The outer `SELECT *` includes `m`, so compilation keeps `m`'s row
      // scalars and the common expressions those scalars reference.
      const view = buildView({
        tables: { m: tableBinding({ scalars: { R: 'Base + x' } }) },
        bindings: { Base: scalarBinding('1 + 1') },
      });
      const outer = compileView(
        structuredQueryToNode({
          from: level('SELECT 1 AS x'),
          inner_join: { from: 'm', on: '1 = 1' },
        }),
        view,
        { fusion: true },
      );
      expect(resolveIdentifiers(outer)).toMatchInlineSnapshot(
        `"WITH 1 + 1 AS Base, m AS (SELECT *, Base + x AS R FROM m) SELECT * FROM (SELECT * FROM (SELECT 1 AS x) AS __subquery_1 INNER JOIN m ON 1 = 1)"`,
      );
    });

    it('keeps no view entry for an outer `*` whose relations read no view table', () => {
      // No relation reads `m`, so compilation omits `m`'s row scalar `R` and
      // the common expression `Base` that `R` references.
      const view = buildView({
        tables: { m: tableBinding({ scalars: { R: 'Base + x' } }) },
        bindings: { Base: scalarBinding('1 + 1') },
      });
      const outer = compileView(structuredQueryToNode({ from: level('SELECT 1 AS x') }), view, {
        fusion: true,
      });
      expect(resolveIdentifiers(outer)).toMatchInlineSnapshot(`"SELECT * FROM (SELECT 1 AS x)"`);
    });

    it("declines to hoist a user CTE named after a kept CTE's physical table", () => {
      // Hoisting `phys` beside the view CTE `b` (which reads `FROM phys`)
      // would capture b's physical reference. The wrap keeps the user's entry
      // scoped inside the derived table, invisible to b's body. (Raw queries
      // never hoist; only the structured path reaches this guard.)
      const view = buildView({
        tables: { b: tableBinding({ table: 'phys', where: 'x = 1' }) },
      });
      const sql = resolveIdentifiers(
        compileView(
          structuredQueryToNode({
            with: { phys: { cte: { sql: 'SELECT 1 AS one' } } },
            select: [{ as: { total: 'count()' } }],
            from: 'b',
            inner_join: { from: 'phys', on: 'b.one = phys.one' },
          }),
          view,
          { fusion: true },
        ),
      );
      expect(sql.indexOf('phys AS (')).toBeGreaterThan(sql.indexOf('FROM ('));
    });

    it('still resolves view entries the wrapper itself references outside the seal', () => {
      // The seal must silence only the child's text — the wrapper's own
      // clauses still bind against the view. `Env` reads a MATERIALIZED
      // column (resolvable only against the physical table; see the skill's
      // "MATERIALIZED columns vs SELECT *" — re-emitting the `otel_logs` CTE
      // here is what broke it on CH 24+): the sealed child keeps its lifted
      // CSE, while the wrapper's `Total` reference emits the aggregate CSE —
      // and no table CTE rides along with it.
      const view = buildView({
        tables: {
          otel_logs: tableBinding({
            scalars: {
              Env: "coalesce(nullif(`__otel_materialized_env`, ''), ResourceAttributes['env'])",
              Total: 'count()',
            },
          }),
        },
      });
      const outer = compileView(
        structuredQueryToNode({
          select: [{ as: { t: 'Total' } }],
          from: level('SELECT Env FROM otel_logs GROUP BY Env'),
        }),
        view,
        { fusion: true },
      );
      expect(resolveIdentifiers(outer)).toMatchInlineSnapshot(
        `"WITH count() AS Total SELECT Total AS t FROM (WITH otel_logs AS (SELECT ResourceAttributes, __otel_materialized_env, coalesce(nullif(__otel_materialized_env, ''), ResourceAttributes['env']) AS Env FROM otel_logs) SELECT * FROM (SELECT Env FROM otel_logs GROUP BY Env))"`,
      );
    });
  });

  describe('projection pruning (non-aggregate scalars)', () => {
    // The table CTE projects `*` + only the referenced non-aggregate scalars, so
    // an unreferenced map-extraction scalar never rides through the analyzer.
    it('keeps only the referenced non-aggregate scalar in the table CTE', () => {
      const view = buildView({
        tables: {
          spans: tableBinding({
            where: 'Timestamp > 0',
            scalars: { Used: "Attributes['used']", Unused: "Attributes['unused']" },
          }),
        },
      });
      const sql = compileResolved('SELECT Used FROM spans', view);
      expect(sql).toContain("Attributes['used'] AS Used");
      expect(sql).not.toContain('Unused');
      expect(sql).toMatchInlineSnapshot(
        `"WITH Attributes['used'] AS Used SELECT Used FROM spans WHERE Timestamp > 0"`,
      );
    });

    it('keeps a scalar pulled in transitively by another kept scalar', () => {
      const view = buildView({
        tables: {
          spans: tableBinding({
            where: 'Timestamp > 0',
            scalars: {
              Base: "Attributes['b']",
              Derived: 'concat(Base, Base)',
              Unused: "Attributes['u']",
            },
          }),
        },
      });
      const sql = compileResolved('SELECT Derived FROM spans', view);
      expect(sql).toContain('AS Derived');
      expect(sql).toContain('AS Base');
      expect(sql).not.toContain('Unused');
      expect(sql).toMatchInlineSnapshot(
        `"WITH Attributes['b'] AS Base, Base || Base AS Derived SELECT Derived FROM spans WHERE Timestamp > 0"`,
      );
    });

    it('keeps a scalar referenced only by the table WHERE', () => {
      const view = buildView({
        tables: {
          spans: tableBinding({
            where: 'Flag = 1',
            scalars: { Flag: "Attributes['flag'] = 'on'", Unused: "Attributes['u']" },
          }),
        },
      });
      const sql = compileResolved('SELECT TraceId FROM spans', view);
      expect(sql).toContain('AS Flag');
      expect(sql).not.toContain('Unused');
      expect(sql).toMatchInlineSnapshot(
        `"WITH Attributes['flag'] = 'on' AS Flag SELECT TraceId FROM spans WHERE Flag = 1"`,
      );
    });

    it('drops a table CTE that prunes down to a no-op (no scalars, no WHERE)', () => {
      const view = buildView({
        tables: { spans: tableBinding({ scalars: { Unused: "Attributes['u']" } }) },
      });
      const sql = compileResolved('SELECT TraceId FROM spans', view);
      expect(sql).toBe('SELECT TraceId FROM spans');
      expect(sql).toMatchInlineSnapshot(`"SELECT TraceId FROM spans"`);
    });

    it('keeps every scalar when the query selects columns dynamically (star)', () => {
      const view = buildView({
        tables: {
          spans: tableBinding({
            where: 'Timestamp > 0',
            scalars: { A: "Attributes['a']", B: "Attributes['b']" },
          }),
        },
      });
      // `SELECT *, TraceId` is not a plain-star passthrough, but the `*` may read
      // any scalar by name, so all are kept (the `*` contract).
      const sql = compileResolved('SELECT *, TraceId FROM spans', view);
      expect(sql).toContain('AS A');
      expect(sql).toContain('AS B');
      expect(sql).toMatchInlineSnapshot(
        `"WITH spans AS (SELECT *, Attributes['a'] AS A, Attributes['b'] AS B FROM spans WHERE Timestamp > 0) SELECT *, TraceId FROM spans"`,
      );
    });

    it('keeps every scalar when the query uses a COLUMNS matcher', () => {
      const view = buildView({
        tables: {
          spans: tableBinding({
            where: 'Timestamp > 0',
            scalars: { A: "Attributes['a']", B: "Attributes['b']" },
          }),
        },
      });
      const sql = compileResolved("SELECT COLUMNS('A') FROM spans", view);
      expect(sql).toContain('AS A');
      expect(sql).toContain('AS B');
      expect(sql).toMatchInlineSnapshot(
        `"WITH spans AS (SELECT *, Attributes['a'] AS A, Attributes['b'] AS B FROM spans WHERE Timestamp > 0) SELECT COLUMNS('A') FROM spans"`,
      );
    });

    it('does not gate on count(*) — still prunes the unreferenced scalar', () => {
      const view = buildView({
        tables: {
          spans: tableBinding({ where: 'Timestamp > 0', scalars: { Unused: "Attributes['u']" } }),
        },
      });
      const sql = compileResolved('SELECT count(*) FROM spans', view);
      expect(sql).not.toContain('Unused');
      expect(sql).toMatchInlineSnapshot(`"SELECT count() FROM spans WHERE Timestamp > 0"`);
    });

    it('keeps every scalar for an omitted/empty structured select (it lowers to SELECT *)', () => {
      const view = buildView({
        tables: {
          spans: tableBinding({ scalars: { A: "Attributes['a']", B: "Attributes['b']" } }),
        },
      });
      // `select` omitted + group_by is non-passthrough inline; it lowers to
      // `SELECT * ... GROUP BY A`, so the `*` contract must keep BOTH A and B.
      const sql = resolveIdentifiers(
        compileView(structuredQueryToNode({ from: 'spans', group_by: 'A' }), view, {
          fusion: true,
        }),
      );
      expect(sql).toContain('AS A');
      expect(sql).toContain('AS B');
      expect(sql).toMatchInlineSnapshot(
        `"WITH spans AS (SELECT *, Attributes['a'] AS A, Attributes['b'] AS B FROM spans) SELECT * FROM spans GROUP BY A"`,
      );
    });

    it('does not crash on a BigInt structured param, and still prunes', () => {
      const view = buildView({
        tables: {
          spans: tableBinding({ scalars: { Used: "Attributes['u']", Unused: "Attributes['x']" } }),
        },
      });
      const sql = resolveIdentifiers(
        compileView(
          structuredQueryToNode({
            select: ['Used'],
            from: 'spans',
            where: { sql: 'n = {n:UInt64}', parameters: { n: 9007199254740993n } },
          }),
          view,
          { fusion: true },
        ),
      );
      expect(sql).toContain('AS Used');
      expect(sql).not.toContain('Unused');
      expect(sql).toMatchInlineSnapshot(
        `"WITH Attributes['u'] AS Used SELECT Used FROM spans WHERE n = {qp0:UInt64}"`,
      );
    });

    it('prunes around untuple (treated as static, not a dynamic-column read)', () => {
      const view = buildView({
        tables: {
          spans: tableBinding({
            scalars: { Pair: '(ServiceName, Duration)', Unused: "Attributes['u']" },
          }),
        },
      });
      const sql = compileResolved('SELECT untuple(Pair) FROM spans', view);
      expect(sql).toContain('AS Pair');
      expect(sql).not.toContain('Unused');
      expect(sql).toMatchInlineSnapshot(
        `"WITH (ServiceName, Duration) AS Pair SELECT untuple(Pair) FROM spans"`,
      );
    });

    it('drops a CSE referenced only by a pruned scalar', () => {
      // `Threshold` (top-level CSE) is referenced only by the `Spike` scalar; if
      // `Spike` is pruned, `Threshold` must go too.
      const view = buildView({
        tables: {
          spans: tableBinding({ where: 'Timestamp > 0', scalars: { Spike: 'Dur > Threshold' } }),
        },
        bindings: { Threshold: scalarBinding('count()') },
      });
      const sql = compileResolved('SELECT TraceId FROM spans', view);
      expect(sql).not.toContain('Threshold');
      // and it is kept when the scalar that needs it is referenced
      expect(compileResolved('SELECT Spike FROM spans', view)).toContain('AS Threshold');
      expect(sql).toMatchInlineSnapshot(`"SELECT TraceId FROM spans WHERE Timestamp > 0"`);
    });
  });

  describe('user WITH hoisting', () => {
    it('hoists a structured user WITH into the view WITH (no derived-table wrap)', () => {
      const view = buildView({ tables: { spans: tableBinding({ scalars: { Model: 'm' } }) } });
      const node = structuredQueryToNode({
        with: { my_cte: { cte: 'SELECT Model FROM spans' } },
        select: ['*'],
        from: 'my_cte',
      });
      const sql = resolveIdentifiers(compileView(node, view, { fusion: true }));
      expect(sql.startsWith('WITH ')).toBe(true);
      expect(sql).not.toContain('SELECT * FROM (\n');
      expect(sql).toContain('my_cte AS (');
      // the view CTE is emitted before the user CTE so the user CTE can see it
      expect(sql.indexOf('spans AS (')).toBeLessThan(sql.indexOf('my_cte AS ('));
      expect(sql).toMatchInlineSnapshot(
        `"WITH spans AS (SELECT *, m AS Model FROM spans), my_cte AS (SELECT Model FROM spans) SELECT * FROM my_cte"`,
      );
    });

    it('falls back to the derived-table wrap when a user WITH name collides with a view entry', () => {
      const view = buildView({ tables: { spans: tableBinding({ scalars: { Model: 'm' } }) } });
      const node = structuredQueryToNode({
        with: { spans: { cte: 'SELECT 1' } },
        select: ['*'],
        from: 'spans',
      });
      const sql = resolveIdentifiers(compileView(node, view, { fusion: true }));
      expect(sql).toContain('SELECT * FROM (');
      expect(sql).toMatchInlineSnapshot(
        `"WITH spans AS (SELECT *, m AS Model FROM spans) SELECT * FROM (WITH spans AS (SELECT 1) SELECT * FROM spans)"`,
      );
    });
  });

  describe('CSE body dedup', () => {
    it('emits an identical CSE body once and chains the duplicate', () => {
      const view = buildView({
        tables: { spans: tableBinding() },
        bindings: { A: scalarBinding('count()'), B: scalarBinding('count()') },
      });
      const sql = resolveIdentifiers(
        compileView(structuredQueryToNode({ select: ['A', 'B'], from: 'spans' }), view, {
          fusion: true,
        }),
      );
      expect(sql.match(/count\(\)/g)?.length).toBe(1);
      expect(sql).toContain('count() AS A');
      expect(sql).toContain('A AS B');
      expect(sql).toMatchInlineSnapshot(
        `"WITH count() AS A, A AS B SELECT * FROM (SELECT A, B FROM spans)"`,
      );
    });
  });

  describe('WHERE-only table CTE fusion', () => {
    // A table CTE that prunes to just a WHERE is folded into a structured
    // single-table query, dropping the CTE level — the biggest depth win on
    // wide tables.
    it('preserves the CTE and binding scope when source ownership is unknown', () => {
      const view = buildView({
        tables: {
          spans: tableBinding({ where: 'Timestamp > 0', scalars: { Unused: "Attributes['u']" } }),
        },
        bindings: { Throughput: scalarBinding('count()') },
      });
      const sql = resolveIdentifiers(
        compileView(
          structuredQueryToNode({
            select: ['ServiceName', { as: { tp: 'Throughput' } }],
            from: 'spans',
            group_by: 'ServiceName',
          }),
          view,
          { fusion: true },
        ),
      );
      expect(sql).toContain('spans AS (');
      expect(sql).toContain('count() AS Throughput');
      expect(sql).toMatch(/FROM spans WHERE .*Timestamp > 0/);
      expect(sql).toContain('GROUP BY ServiceName');
      expect(sql).not.toContain('Unused');
      expect(sql).toMatchInlineSnapshot(
        `"WITH count() AS Throughput, spans AS (SELECT * FROM spans WHERE Timestamp > 0) SELECT * FROM (SELECT ServiceName, Throughput AS tp FROM spans GROUP BY ServiceName)"`,
      );
    });

    it('emits no WITH at all when the table WHERE is the only view contribution', () => {
      const view = buildView({ tables: { spans: tableBinding({ where: 'Timestamp > 0' }) } });
      const sql = resolveIdentifiers(
        compileView(
          structuredQueryToNode({ select: [{ as: { c: 'count()' } }], from: 'spans' }),
          view,
          {
            fusion: true,
          },
        ),
      );
      expect(sql).not.toContain('WITH');
      expect(sql).toMatch(/FROM spans WHERE .*Timestamp > 0/);
      expect(sql).toMatchInlineSnapshot(`"SELECT count() AS c FROM spans WHERE Timestamp > 0"`);
    });

    it('AND-combines the user WHERE with the fused view WHERE', () => {
      const view = buildView({ tables: { spans: tableBinding({ where: 'Timestamp > 0' }) } });
      const sql = resolveIdentifiers(
        compileView(
          structuredQueryToNode({
            select: ['ServiceName'],
            from: 'spans',
            where: 'Level = 3',
            group_by: 'ServiceName',
          }),
          view,
          { fusion: true },
        ),
      );
      expect(sql).not.toContain('spans AS (');
      expect(sql).toContain('Timestamp > 0');
      expect(sql).toContain('Level = 3');
      expect(sql).toMatchInlineSnapshot(
        `"SELECT ServiceName FROM spans WHERE Timestamp > 0 AND Level = 3 GROUP BY ServiceName"`,
      );
    });

    it('lifts a kept scalar to a CSE and fuses the WHERE (structured single-table)', () => {
      // The referenced `Model` scalar is CSE-lifted (not projected), so the table
      // CTE collapses to WHERE-only and the WHERE folds into the query — a single
      // level, no `"spans" AS (` CTE.
      const view = buildView({
        tables: {
          spans: tableBinding({ where: 'Timestamp > 0', scalars: { Model: "Attributes['m']" } }),
        },
      });
      const sql = resolveIdentifiers(
        compileView(structuredQueryToNode({ select: ['Model'], from: 'spans' }), view, {
          fusion: true,
        }),
      );
      expect(sql).not.toContain('spans AS (');
      expect(sql).toContain("Attributes['m'] AS Model");
      expect(sql).toMatch(/FROM spans WHERE .*Timestamp > 0/);
      expect(sql).toMatchInlineSnapshot(
        `"WITH Attributes['m'] AS Model SELECT Model FROM spans WHERE Timestamp > 0"`,
      );
    });

    it('fuses a raw single-table query by folding the view WHERE into it (no CTE)', () => {
      // The raw counterpart of structured WHERE-fusion: the view WHERE is injected
      // into the raw statement and re-rendered, so the table CTE disappears.
      const view = buildView({ tables: { spans: tableBinding({ where: 'Timestamp > 0' }) } });
      const sql = compileResolved('SELECT count() FROM spans', view);
      expect(sql).not.toContain('spans AS (');
      expect(sql).toMatch(/FROM spans WHERE .*Timestamp > 0/);
      expect(sql).toMatchInlineSnapshot(`"SELECT count() FROM spans WHERE Timestamp > 0"`);
    });
  });

  describe('non-aggregate scalar CSE-lifting (single-table, non-dynamic)', () => {
    // A single view table's referenced non-aggregate scalars become top-level
    // CSEs (like aggregates) instead of table-CTE projection columns, so the wide
    // `SELECT *` CTE level disappears. ClickHouse resolves the CSE's column refs
    // against the query's FROM, order-independently.
    it('lifts a referenced scalar to a CSE and drops the table CTE (raw, no WHERE)', () => {
      const view = buildView({
        tables: { spans: tableBinding({ scalars: { Model: "Attributes['model']" } }) },
      });
      const sql = compileResolved('SELECT Model FROM spans', view);
      expect(sql).not.toContain('spans AS (');
      expect(sql).toContain("Attributes['model'] AS Model");
      expect(sql).toMatchInlineSnapshot(
        `"WITH Attributes['model'] AS Model SELECT Model FROM spans"`,
      );
    });

    it('lifts a scalar→scalar chain (both become CSEs)', () => {
      const view = buildView({
        tables: {
          spans: tableBinding({
            scalars: {
              Base: "Attributes['b']",
              Derived: 'concat(Base, Base)',
              Unused: "Attributes['u']",
            },
          }),
        },
      });
      const sql = compileResolved('SELECT Derived FROM spans', view);
      expect(sql).not.toContain('spans AS (');
      expect(sql).toContain('AS Derived');
      expect(sql).toContain('AS Base'); // pulled in by Derived
      expect(sql).not.toContain('Unused'); // unreferenced scalar pruned
      expect(sql).toMatchInlineSnapshot(
        `"WITH Attributes['b'] AS Base, Base || Base AS Derived SELECT Derived FROM spans"`,
      );
    });

    it('does NOT lift across a JOIN (ambiguous — scalar stays embedded in the CTE)', () => {
      const view = buildView({
        tables: { spans: tableBinding({ scalars: { Model: "Attributes['m']" } }) },
      });
      const sql = compileResolved('SELECT Model FROM spans JOIN other USING (id)', view);
      // Multi-table → not collapsed → the scalar stays embedded in the spans CTE.
      expect(sql).toMatch(/spans AS \([^)]*Attributes\['m'\] AS Model\b/);
      expect(sql).toMatchInlineSnapshot(
        `"WITH spans AS (SELECT *, Attributes['m'] AS Model FROM spans) SELECT Model FROM spans INNER JOIN other USING (id)"`,
      );
    });

    it('does NOT lift when the query re-aliases the scalar', () => {
      const view = buildView({
        tables: { spans: tableBinding({ scalars: { Model: "Attributes['m']" } }) },
      });
      // Re-aliasing `Model` would bind it twice if lifted. The query's own
      // `Model` is what it reads, so the view scalar goes unreferenced and its
      // table CTE, projecting nothing the query needs, is not emitted.
      const sql = compileResolved('SELECT Duration AS Model FROM spans', view);
      expect(sql).not.toContain('WITH');
      expect(sql).toMatchInlineSnapshot(`"SELECT Duration AS Model FROM spans"`);
    });

    it('does NOT lift a scalar shadowed by a same-named top-level binding (keeps the CTE)', () => {
      // The table scalar `Foo` is in `hide` (a top-level binding `Foo` shadows
      // it). Lifting it would emit a duplicate top-level `WITH "Foo"` AND flip the
      // shadowing — so the projection CTE is kept; the table scalar stays scoped
      // inside it, leaving exactly one top-level `Foo` CSE (the binding).
      const view = buildView({
        tables: { spans: tableBinding({ scalars: { Foo: "Attributes['x']" } }) },
        bindings: { Foo: scalarBinding('count()') },
      });
      const sql = compileResolved('SELECT Foo FROM spans', view);
      expect(sql).toMatch(/WITH count\(\) AS Foo, spans AS \(/);
      expect(sql).toMatchInlineSnapshot(
        `"WITH count() AS Foo, spans AS (SELECT *, Attributes['x'] AS Foo FROM spans) SELECT * FROM (SELECT Foo FROM spans)"`,
      );
    });

    it('mirrors a bare GROUP BY dimension into the SELECT when folding the WHERE (structured)', () => {
      // The instruction boundary runs `prependMissingGroupByDimensions` before
      // the lowering: a bare-string group_by dim not in the select (e.g.
      // `_time_bucket`) is projected, or the result Table silently loses it.
      const view = buildView({ tables: { spans: tableBinding({ where: 'Timestamp > 0' }) } });
      const sql = resolveIdentifiers(
        compileView(
          structuredQueryToNode(
            prependMissingGroupByDimensions({
              select: [{ as: { value: 'count()' } }],
              from: 'spans',
              group_by: ['_time_bucket', 'ServiceName'],
            }),
          ),
          view,
          { fusion: true },
        ),
      );
      expect(sql).not.toContain('spans AS ('); // collapsed
      expect(sql).toContain('_time_bucket');
      expect(sql).toContain('ServiceName');
      expect(sql).toMatchInlineSnapshot(
        `"SELECT _time_bucket, ServiceName, count() AS value FROM spans WHERE Timestamp > 0 GROUP BY _time_bucket, ServiceName"`,
      );
    });
  });

  describe('window scalars (the shape a `measure` lowers to)', () => {
    // A window function is row-level but cannot be lifted to a top-level CSE:
    // an aggregate reading one is `ILLEGAL_AGGREGATION`. So a query that
    // reaches such a scalar keeps the table CTE that evaluates it.
    const counterView = () =>
      buildView({
        tables: {
          metrics: tableBinding({
            table: 'otel_metrics_sum',
            scalars: {
              BytesKey: "if(MetricName = 'net.io', cityHash64(ServiceName), 0)",
              BytesPrev:
                'lagInFrame(toNullable(Value)) OVER (PARTITION BY BytesKey ORDER BY TimeUnix)',
              Bytes: 'sumIf(greatest(0., Value - BytesPrev), BytesKey != 0)',
              Model: "Attributes['model']",
            },
          }),
        },
      });

    it('keeps the table CTE when an aggregating query reaches the window scalar', () => {
      const sql = compileResolved('SELECT Bytes FROM metrics', counterView());
      // The aggregate is still a top-level CSE; the window it reads is evaluated
      // one level down, in the CTE that the collapse would have removed.
      expect(sql).toContain('metrics AS (');
      expect(sql).toContain('OVER (PARTITION BY BytesKey ORDER BY TimeUnix) AS BytesPrev');
      expect(sql).toMatchInlineSnapshot(
        `"WITH sumIf(greatest(0., Value - BytesPrev), BytesKey != 0) AS Bytes, metrics AS (SELECT *, CASE WHEN MetricName = 'net.io' THEN cityHash64(ServiceName) ELSE 0 END AS BytesKey, lagInFrame(toNullable(Value)) OVER (PARTITION BY BytesKey ORDER BY TimeUnix) AS BytesPrev FROM otel_metrics_sum WHERE BytesKey != 0) SELECT * FROM (SELECT Bytes FROM metrics)"`,
      );
    });

    it('keeps the table CTE when a non-aggregating query selects the window scalar itself', () => {
      const sql = compileResolved('SELECT BytesPrev FROM metrics', counterView());
      expect(sql).toContain('metrics AS (');
      expect(sql).toMatchInlineSnapshot(
        `"WITH metrics AS (SELECT MetricName, ServiceName, TimeUnix, Value, CASE WHEN MetricName = 'net.io' THEN cityHash64(ServiceName) ELSE 0 END AS BytesKey, lagInFrame(toNullable(Value)) OVER (PARTITION BY BytesKey ORDER BY TimeUnix) AS BytesPrev FROM otel_metrics_sum) SELECT BytesPrev FROM metrics"`,
      );
    });

    it('still collapses a query on the same view that reaches no window scalar', () => {
      // Declaring a measure must not cost every other query on the base view its
      // collapse — the guard is on reachability, not on the table's scalar set.
      const sql = compileResolved('SELECT Model FROM metrics', counterView());
      expect(sql).not.toContain('metrics AS (');
      expect(sql).toMatchInlineSnapshot(
        `"WITH Attributes['model'] AS Model SELECT Model FROM otel_metrics_sum"`,
      );
    });
  });

  describe('scoping an engine-derived aggregate (a lowered measure)', () => {
    // Its body names columns the author never chose, so it only resolves against
    // the table it was derived for.
    const measureView = () =>
      buildView({
        tables: {
          metrics: tableBinding({
            table: 'otel_metrics_sum',
            derivedScalars: { Increase: 'sumIf(greatest(0., Value - Prev), Key != 0)' },
          }),
          gauge: tableBinding({
            table: 'otel_metrics_gauge',
            derivedScalars: { Latest: 'max(Value)' },
          }),
        },
      });

    it('promotes it for a query whose sole FROM is its own table', () => {
      const sql = compileResolved('SELECT Increase FROM metrics', measureView());
      expect(sql).toContain('AS Increase');
    });

    it('withholds it when the FROM is a JOIN, so a bare column cannot bind leftmost', () => {
      // Promoting here would let `Value` resolve against whichever relation is
      // leftmost — a wrong number with no error. Leaving it out makes ClickHouse
      // say `Unknown identifier` instead.
      const sql = compileResolved(
        'SELECT Increase FROM metrics JOIN gauge USING (id)',
        measureView(),
      );
      expect(sql).not.toContain('AS Increase');
      expect(sql).not.toContain('AS Latest');
    });

    it('withholds it when the FROM is a subquery the compiler cannot pin', () => {
      const sql = compileResolved('SELECT Increase FROM (SELECT * FROM other)', measureView());
      expect(sql).not.toContain('AS Increase');
    });

    it('still promotes an author-written aggregate across a JOIN', () => {
      // Unchanged: the author chose those column names and can qualify them.
      const view = buildView({
        tables: { a: tableBinding({ scalars: { Total: 'count()' } }), b: tableBinding() },
      });
      expect(compileResolved('SELECT Total FROM a JOIN b USING (id)', view)).toContain('AS Total');
    });
  });

  describe('an aggregate scalar shadowed by a top-level binding', () => {
    it('is dropped entirely rather than projected beside `*`', () => {
      // `SELECT *, count() AS Foo` is NOT_AN_AGGREGATE, which fails every query
      // on the table — including ones that never mention the name.
      const view = buildView({
        tables: { spans: tableBinding({ scalars: { Foo: 'count()' } }) },
        bindings: { Foo: scalarBinding('sum(Duration)') },
      });
      const sql = compileResolved('SELECT * FROM spans', view);
      expect(sql).not.toContain('count() AS Foo');
      expect(compileResolved('SELECT Foo FROM spans', view)).toContain('sum(Duration) AS Foo');
    });
  });

  describe('renaming-alias collapse (FROM rewritten to the physical table)', () => {
    // The shape every shipped pack view now has: a semantic alias (`logs`)
    // over a distinct physical table (`otel_logs`). The single-table collapse
    // still applies — the query's FROM is rewritten to the physical relation,
    // since dropping the CTE leaves nothing to bind the alias.
    const renamingView = (extra: Partial<Parameters<typeof tableBinding>[0]> = {}) =>
      buildView({
        tables: { logs: tableBinding({ table: 'otel_logs', ...extra }) },
      });

    it('collapses a structured single-table query (WHERE folded, FROM rewritten)', () => {
      const view = renamingView({
        where: 'Timestamp > 0',
        scalars: { Model: "Attributes['m']" },
      });
      const sql = resolveIdentifiers(
        compileView(
          structuredQueryToNode({ select: ['Model'], from: 'logs', where: 'Level = 3' }),
          view,
          {
            fusion: true,
          },
        ),
      );
      expect(sql).not.toContain('logs AS (');
      expect(sql).not.toMatch(/FROM logs\b/);
      expect(sql).toMatchInlineSnapshot(
        `"WITH Attributes['m'] AS Model SELECT Model FROM otel_logs WHERE Timestamp > 0 AND Level = 3"`,
      );
    });

    it('collapses a structured query when the alias carries no WHERE (bare rewrite)', () => {
      const view = renamingView();
      const sql = resolveIdentifiers(
        compileView(
          structuredQueryToNode({ select: [{ as: { c: 'count()' } }], from: 'logs' }),
          view,
          {
            fusion: true,
          },
        ),
      );
      expect(sql).toMatchInlineSnapshot(`"SELECT count() AS c FROM otel_logs"`);
    });

    it('collapses a raw single-table query (FROM identifier spliced)', () => {
      const view = renamingView({ where: 'Timestamp > 0' });
      const sql = compileResolved('SELECT count() FROM logs', view);
      expect(sql).toMatchInlineSnapshot(`"SELECT count() FROM otel_logs WHERE Timestamp > 0"`);
    });

    it('fuses a clause-bearing raw passthrough (FROM rewritten inside the statement)', () => {
      // `SELECT * FROM logs ORDER BY … LIMIT …` takes the raw fusion path,
      // which re-renders the parsed statement — the FROM must be rewritten
      // there too, or the fused SQL names a relation that no longer exists.
      const view = renamingView({ where: 'Timestamp > 0' });
      const sql = compileResolved('SELECT * FROM logs ORDER BY Timestamp DESC LIMIT 5', view);
      expect(sql).not.toMatch(/FROM logs\b/);
      expect(sql).toMatchInlineSnapshot(
        `"SELECT * FROM otel_logs WHERE Timestamp > 0 ORDER BY Timestamp DESC LIMIT 5"`,
      );
    });

    it('collapses a view WHERE carrying a LIKE escape without corrupting it', () => {
      // `\_` is a literal underscore. The literal keeps its spelling through
      // the round trip, so the collapse proceeds; dropping the backslash would
      // silently widen the view's mandatory filter.
      const view = renamingView({ where: "Body NOT LIKE 'a\\_b'" });
      const sql = compileResolved('SELECT count() FROM logs', view);
      expect(sql).not.toMatch(/LIKE 'a_b'/);
      expect(sql).toMatchInlineSnapshot(
        `"SELECT count() FROM otel_logs WHERE Body NOT LIKE 'a\\\\_b'"`,
      );
    });

    it('keeps the CTE for a multi-table query (a JOIN reference cannot be rewritten)', () => {
      const view = renamingView({ where: 'Timestamp > 0' });
      const sql = compileResolved('SELECT count() FROM logs JOIN other USING (id)', view);
      expect(sql).toMatchInlineSnapshot(
        `"WITH logs AS (SELECT * FROM otel_logs WHERE Timestamp > 0) SELECT count() FROM logs INNER JOIN other USING (id)"`,
      );
    });
  });

  // The reason this whole pass exists: ClickHouse's analyzer is super-linear in
  // (columns × nesting depth), so a bare `SELECT *` over a wide view table must
  // compile to ONE `SELECT *` level — never the nested `SELECT * FROM (SELECT *
  // FROM …)` shape — or a DESCRIBE/plan over `system.metric_log` (~1.8k cols)
  // takes ~9s instead of ~0.2s.
  describe('single-level fusion (analyzer fast path)', () => {
    const NESTED_STAR = /SELECT \* FROM \(/;

    it('fuses the real log-stream shape: structured `{ from }` + injected WHERE + scalars', () => {
      // The data-block path builds `structuredQueryToNode({ from: 'logs' })`.
      // A level's spec adds the time-range and service-filter predicates;
      // this fixture declares both predicates in the table's WHERE clause.
      const view = buildView({
        tables: {
          logs: tableBinding({
            where: 'ServiceName = {ServiceName:String} AND Timestamp >= {start:DateTime}',
            scalars: { Sev: 'SeverityText' },
          }),
        },
      });
      const sql = resolveIdentifiers(
        compileView(structuredQueryToNode({ from: 'logs' }), view, { fusion: true }),
      );
      expect(sql).not.toMatch(NESTED_STAR);
      expect(sql).not.toContain('logs AS (');
      expect(sql).toContain('SeverityText AS Sev');
      expect(sql).toContain('WHERE ServiceName = {ServiceName:String}');
      expect(sql).toMatchInlineSnapshot(
        `"SELECT *, SeverityText AS Sev FROM logs WHERE ServiceName = {ServiceName:String} AND Timestamp >= {start:DateTime}"`,
      );
    });

    it('merges a user WHERE / ORDER BY / LIMIT into the fused projection', () => {
      const view = buildView({
        tables: { logs: tableBinding({ where: 'ServiceName = {ServiceName:String}' }) },
      });
      const sql = resolveIdentifiers(
        compileView(
          structuredQueryToNode({
            from: 'logs',
            where: 'Level = 3',
            order_by: { by: { Timestamp: 'DESC' } },
            limit: 200,
          }),
          view,
          { fusion: true },
        ),
      );
      expect(sql).not.toMatch(NESTED_STAR);
      // both the view WHERE and the user WHERE are present, AND-combined
      expect(sql).toContain('ServiceName = {ServiceName:String}');
      expect(sql).toContain('Level = 3');
      expect(sql).toContain('ORDER BY');
      expect(sql).toContain('LIMIT 200');
      expect(sql).toMatchInlineSnapshot(
        `"SELECT * FROM logs WHERE ServiceName = {ServiceName:String} AND Level = 3 ORDER BY Timestamp DESC LIMIT 200"`,
      );
    });

    it('fuses an opaque `SELECT * FROM <table>` too (AST-detected)', () => {
      const view = buildView({
        tables: { logs: tableBinding({ where: 'ServiceName = {ServiceName:String}' }) },
      });
      const sql = compileResolved('SELECT * FROM logs', view);
      expect(sql).not.toMatch(NESTED_STAR);
      expect(sql).not.toContain('logs AS (');
      expect(sql).toContain('WHERE ServiceName = {ServiceName:String}');
      expect(sql).toMatchInlineSnapshot(
        `"SELECT * FROM logs WHERE ServiceName = {ServiceName:String}"`,
      );
    });

    it('carries a relation modifier the IR has no shape for, and never fuses across it', () => {
      // `FINAL` is carried as opaque relation text by the boundary parse, so
      // the FROM names no view table: the query inlines under the table's CTE
      // rather than fusing into its projection, and the modifier survives.
      const view = buildView({
        tables: { logs: tableBinding({ scalars: { Sev: 'SeverityText' } }) },
      });
      const sql = compileResolved('SELECT * FROM logs FINAL', view);
      expect(sql).toContain('FINAL');
      expect(sql).toMatchInlineSnapshot(
        `"WITH logs AS (SELECT *, SeverityText AS Sev FROM logs) SELECT * FROM logs FINAL"`,
      );
    });
  });

  describe('schema-qualified', () => {
    it('keeps a schema-qualified table CTE referenced by raw SQL', () => {
      // The CTE is keyed by the joined `db.tbl` name, but the lexer splits the
      // raw-SQL reference into `db` `.` `tbl`; the dotted run must be rejoined
      // so the CTE — carrying this table's scalar binding — survives pruning.
      // (chDB confirms a quoted-dot CTE name shadows a `db.tbl` reference.) A JOIN
      // makes the query multi-table (not CSE-collapsed), so the dotted-name CTE is
      // what we assert on.
      const view = buildView({
        tables: { 'mydb.spans': tableBinding({ scalars: { Model: "Attributes['model']" } }) },
      });
      const sql = compileResolved('SELECT Model FROM mydb.spans JOIN ext USING (id)', view);
      expect(sql).toMatch(/`mydb\.spans` AS \([^)]*Attributes\['model'\] AS Model\b/);
      expect(sql).toMatchInlineSnapshot(
        `"WITH \`mydb.spans\` AS (SELECT *, Attributes['model'] AS Model FROM mydb.spans) SELECT Model FROM mydb.spans INNER JOIN ext USING (id)"`,
      );
    });
  });
});
