import { describe, expect, it } from 'vitest';
import type { QueryFragmentObject } from '@noemata/sql/query_fragment.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { tableSchemaShape } from '@noemata/sql/compile/compile_table_schema.ts';
import { buildView, scalarBinding, tableBinding } from '../testing/view_fixtures.ts';
import type { LoweredParameterizedViewNode } from '../view/model/parameterized_view_node.ts';
import { compileSchema } from '../testing/compile_view.ts';
import { buildViewSpec } from './build_view_spec.ts';

/** Inline `{name:Identifier}` placeholders so tests assert post-binding SQL. */
function resolveIdentifiers(result: QueryFragmentObject): string {
  let sql = result.sql;
  for (const [name, value] of Object.entries(result.parameters ?? {})) {
    sql = sql.replaceAll(`{${name}:Identifier}`, String(value));
  }
  return sql;
}

function compileResolved(view: LoweredParameterizedViewNode, tableName: string): string {
  return resolveIdentifiers(compileSchema(view, tableName));
}

/** The names a compiled schema projection selects, ignoring any `WITH` before it. */
function projectedAliases(sql: string): string[] {
  const projection = sql.slice(sql.lastIndexOf('SELECT '), sql.lastIndexOf(' FROM '));
  return [...projection.matchAll(/ AS (?:`([^`]+)`|([A-Za-z_]\w*))/g)].map(
    ([, quoted, bare]) => quoted ?? bare!,
  );
}

describe('compileTableSchemaQuery', () => {
  it('projects a bare `SELECT *` over a view table that declares no scalars', () => {
    const view = buildView({ tables: { spans: tableBinding() } });
    expect(compileResolved(view, 'spans')).toBe('SELECT * FROM spans');
  });

  it("projects physical columns plus the table's per-row scalars, flat (no CTE, no nesting)", () => {
    const view = buildView({
      tables: { spans: tableBinding({ scalars: { Model: "Attributes['model']" } }) },
    });
    const sql = compileResolved(view, 'spans');
    expect(sql).toBe("SELECT *, Attributes['model'] AS Model FROM spans");
    // The whole point: no derived-table wrap and no table CTE — those are what
    // make the new analyzer quadratic on wide tables.
    expect(sql).not.toContain('SELECT * FROM (');
    expect(sql).not.toMatch(/AS \(/);
  });

  it('reads the physical table an alias renames, not the alias', () => {
    // There is no CTE here to resolve an alias against, so selecting `FROM
    // <alias>` leaves the projection with no table: ClickHouse can't expand
    // `*`, and every scalar's column reference fails to resolve. Aliasing is
    // the norm in the shipped packs (`logs` → `otel_logs`), so this path is
    // what schema lookup actually runs.
    const view = buildView({
      tables: {
        logs: tableBinding({
          table: 'otel_logs',
          scalars: { IsEvent: "ScopeName = 'events'" },
        }),
      },
    });
    expect(compileResolved(view, 'logs')).toBe(
      "SELECT *, ScopeName = 'events' AS IsEvent FROM otel_logs",
    );
  });

  it('falls back to the given name for a table the view does not describe', () => {
    const view = buildView({ tables: { spans: tableBinding() } });
    expect(compileResolved(view, 'otel_metrics_sum')).toBe('SELECT * FROM otel_metrics_sum');
  });

  it('omits aggregate scalars (they cannot share a projection with `*`)', () => {
    const view = buildView({
      tables: {
        spans: tableBinding({
          scalars: { Model: "Attributes['model']", Total: 'count()' },
        }),
      },
    });
    const sql = compileResolved(view, 'spans');
    expect(sql).toContain('AS Model');
    expect(sql).not.toContain('Total');
    expect(sql).not.toContain('count()');
  });

  it('omits a transitively-aggregating scalar even when its own expression is per-row', () => {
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
    // All three are aggregate (Hit transitively), so none are projected.
    expect(compileResolved(view, 'm')).toBe('SELECT * FROM m');
  });

  it('falls back to `SELECT *` for a table the view does not describe', () => {
    const view = buildView({ tables: { spans: tableBinding() } });
    expect(compileResolved(view, 'other-table')).toBe('SELECT * FROM `other-table`');
  });

  it('keeps a referenced top-level CSE in a WITH and prunes unreferenced ones', () => {
    const view = buildView({
      tables: { spans: tableBinding({ scalars: { Ratio: 'Hits / Budget' } }) },
      bindings: { Budget: scalarBinding('100'), Unused: scalarBinding('count()') },
    });
    const sql = compileResolved(view, 'spans');
    expect(sql).toContain('100 AS Budget');
    expect(sql.startsWith('WITH ')).toBe(true);
    expect(sql).toContain('Hits / Budget AS Ratio');
    // Unreferenced binding is dropped rather than carried over the wire.
    expect(sql).not.toContain('Unused');
  });

  it('emits no WITH when no scalar references a top-level CSE', () => {
    const view = buildView({
      tables: { spans: tableBinding({ scalars: { Model: "Attributes['model']" } }) },
      bindings: { Unused: scalarBinding('count()') },
    });
    expect(compileResolved(view, 'spans')).not.toContain('WITH ');
  });
});

describe('tableSchemaShape', () => {
  it('names the physical table an alias renames, and the names the view adds', () => {
    const view = buildView({
      tables: {
        logs: tableBinding({
          table: 'otel_logs',
          scalars: { IsEvent: "ScopeName = 'events'" },
        }),
      },
    });
    expect(tableSchemaShape(buildViewSpec(view, testDialect), 'logs', testDialect)).toEqual({
      table: 'otel_logs',
      scalarNames: ['IsEvent'],
    });
  });

  it('adds nothing for a table the view does not describe', () => {
    const view = buildView({ tables: { spans: tableBinding() } });
    expect(
      tableSchemaShape(buildViewSpec(view, testDialect), 'otel_metrics_sum', testDialect),
    ).toEqual({
      table: 'otel_metrics_sum',
      scalarNames: [],
    });
  });

  it('decomposes the projection it stands in for, so the two cannot drift', () => {
    // The whole contract: probing `table` and unioning `scalarNames` gives the
    // names `compileTableSchemaQuery`'s projection resolves. Reading them back
    // off the compiled SQL is what keeps a change to one honest about the other.
    const view = buildView({
      tables: {
        spans: tableBinding({
          table: 'otel_traces',
          scalars: {
            Model: "SpanAttributes['model']",
            Ratio: 'Hits / Budget',
            Total: 'count()',
          },
          internalScalars: { _rank: 'row_number() OVER ()' },
        }),
      },
      bindings: { Budget: scalarBinding('100') },
    });
    const shape = tableSchemaShape(buildViewSpec(view, testDialect), 'spans', testDialect);
    const sql = compileResolved(view, 'spans');

    // Aggregates (`Total`) and internal helpers (`_rank`) are in neither half.
    expect(shape).toEqual({ table: 'otel_traces', scalarNames: ['Model', 'Ratio'] });
    expect(projectedAliases(sql)).toEqual(shape.scalarNames);
    expect(sql).toContain(`FROM ${shape.table}`);
  });
});
