import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import type { Query } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { tableBinding } from '@noemata/frames/shared/testing/view_fixtures.ts';
import { compileView } from '@noemata/frames/shared/testing/compile_view.ts';
import { createTestClient } from '../../testing/test_client.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';
import { buildView } from '../../testing/clickhouse_view_fixtures.ts';

/** A raw statement as the compiler receives it: parsed at the boundary. */
function parsed(query: Query): QueryNode {
  const fragment = toFragmentObject(query);
  return clickhouseDialect.parseOrThrow(q.uncached, fragment.sql, fragment.parameters);
}

/**
 * End-to-end proof that a CTE alias decoupled from its physical table produces
 * SQL a real ClickHouse ACCEPTS and filters correctly. Two aliases over one
 * physical table — a plain `logs` and a filtered `errors` — must compile to
 * distinct CTEs (`WITH errors AS (SELECT * FROM <phys> WHERE …)`) that run: the
 * unit tests assert compiled text, which alone could pass while the query dies
 * at execution (a renaming CTE that the no-op-drop or collapse optimization
 * wrongly elided would leave the alias unresolved).
 */
describe('alias-decoupled view tables (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let logsTable = '';

  beforeAll(async () => {
    client = createTestClient({ sessionId: 'alias-decoupling' });
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    logsTable = `otel_logs_${suffix}`;
    await client.command({
      query: `CREATE TABLE ${logsTable} (SeverityText String, Body String) ENGINE = MergeTree ORDER BY tuple()`,
    });
    await client.insert({
      table: logsTable,
      values: [
        { SeverityText: 'ERROR', Body: 'boom' },
        { SeverityText: 'INFO', Body: 'ok' },
        { SeverityText: 'ERROR', Body: 'again' },
      ],
      format: 'JSONEachRow',
    });
  });

  afterAll(async () => {
    await client.command({ query: `DROP TABLE IF EXISTS ${logsTable}` });
    await client.close();
  });

  /** A view with two aliases over one physical table: plain `logs` + filtered `errors`. */
  function aliasedView() {
    return buildView({
      tables: {
        logs: tableBinding({ table: logsTable }),
        errors: tableBinding({
          table: logsTable,
          where: { sql: "SeverityText = 'ERROR'", parameters: undefined },
        }),
      },
    });
  }

  /** Compile a query node against the aliased view and run it, inlining identifiers. */
  async function runCompiledNode(node: QueryNode) {
    const view = aliasedView();
    const compiled = compileView(node, view);
    let text = compiled.sql;
    const params: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(compiled.parameters ?? {})) {
      const token = `{${name}:Identifier}`;
      if (text.includes(token)) {
        text = text.replaceAll(token, String(value));
      } else {
        params[name] = value;
      }
    }
    const result = await client.query({ query: text, query_params: params, format: 'JSONEachRow' });
    return (await result.json()) as Record<string, unknown>[];
  }

  /** Compile a raw-SQL query against the aliased view and run it. */
  async function runCompiled(sql: string): Promise<Record<string, unknown>[]> {
    return runCompiledNode(parsed(sql));
  }

  it('reads the unfiltered alias (all rows) over a renamed physical table', async () => {
    const rows = await runCompiled('SELECT count() AS c FROM logs');
    expect(Number(rows[0].c)).toBe(3);
  });

  it('reads a filtered alias over the same physical table (errors only)', async () => {
    const rows = await runCompiled('SELECT count() AS c FROM errors');
    expect(Number(rows[0].c)).toBe(2);
  });

  it('fuses a passthrough `SELECT *` over a filtered renaming alias', async () => {
    // Passthrough shape: the compiler replaces the whole query with the alias's
    // projection (`SELECT * FROM <phys> WHERE …`), so the FUSE path must resolve
    // the physical table, not the alias name.
    const rows = await runCompiled('SELECT * FROM errors');
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.SeverityText === 'ERROR')).toBe(true);
  });

  it('fuses a clause-bearing raw passthrough over a renaming alias (FROM rewritten)', async () => {
    // ORDER BY / LIMIT route the passthrough through the fusion re-render,
    // which must also rewrite `FROM errors` to the physical table — the fused
    // statement keeps no CTE to bind the alias.
    const rows = await runCompiled('SELECT * FROM errors ORDER BY Body ASC LIMIT 1');
    expect(rows).toHaveLength(1);
    expect(rows[0].Body).toBe('again');
    expect(rows[0].SeverityText).toBe('ERROR');
  });

  it('collapses a structured single-table query over a renaming alias', async () => {
    // The inline collapse rewrites the structured `from` slot to the physical
    // relation and folds the alias WHERE — the SQL must run with no CTE level.
    const rows = await runCompiledNode(
      structuredQueryToNode({
        select: [{ as: { c: 'count()' } }],
        from: 'errors',
        where: "Body != 'again'",
      }),
    );
    expect(Number(rows[0].c)).toBe(1);
  });

  it('lifts a renaming alias scalar to a CSE that resolves against the physical FROM', async () => {
    // A view scalar referenced through the collapse becomes a top-level CSE
    // whose column references must resolve against the rewritten physical FROM.
    const view = buildView({
      tables: {
        errors: tableBinding({
          table: logsTable,
          where: { sql: "SeverityText = 'ERROR'", parameters: undefined },
          scalars: { Upper: 'upper(Body)' },
        }),
      },
    });
    const compiled = compileView(
      structuredQueryToNode({
        select: ['Upper'],
        from: 'errors',
        order_by: { by: { Upper: 'asc' } },
      }),
      view,
    );
    let text = compiled.sql;
    for (const [name, value] of Object.entries(compiled.parameters ?? {})) {
      text = text.replaceAll(`{${name}:Identifier}`, String(value));
    }
    const result = await client.query({ query: text, format: 'JSONEachRow' });
    const rows = (await result.json()) as Record<string, unknown>[];
    expect(rows.map((row) => row.Upper)).toEqual(['AGAIN', 'BOOM']);
  });
});
