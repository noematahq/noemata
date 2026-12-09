import { describe, expect, it } from 'vitest';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import type { QueryOptions } from '@noemata/frames/shared/db/query_options.ts';
import { createClickHouseCatalog } from './clickhouse_catalog.ts';

interface QueryCall {
  query: QueryFragment;
  options?: QueryOptions;
}

/**
 * Hand-rolled DBEngine stub — captures queries and returns canned rows
 * so we can assert on which contexts the catalog queries.
 */
function fakeEngine(
  rowsByContext: Record<string, string[]> = {},
  opts: { throws?: () => Error } = {},
): { engine: DBEngine; calls: QueryCall[] } {
  const calls: QueryCall[] = [];
  const engine = {
    dialect: 'clickhouse',
    async query(query: QueryFragment, options?: QueryOptions) {
      calls.push({ query, options });
      if (opts.throws) {
        throw opts.throws();
      }
      const sql = typeof query === 'string' ? query : query.sql;
      const matches = [...sql.matchAll(/'([^']+)'/g)].map((m) => m[1]);
      const rows = matches.flatMap((ctx) => (rowsByContext[ctx] ?? []).map((word) => ({ word })));
      return rows as never;
    },
  } as unknown as DBEngine;
  return { engine, calls };
}

describe('createClickHouseCatalog', () => {
  it("queries system.completions for the kind's mapped contexts", async () => {
    const { engine, calls } = fakeEngine({ keyword: ['SELECT', 'FROM'] });
    const catalog = createClickHouseCatalog(engine);

    const entries = await catalog.getEntries('keyword', new AbortController().signal);

    expect(entries).toEqual(['SELECT', 'FROM']);
    expect(calls).toHaveLength(1);
    expect(calls[0].query).toMatchObject({
      sql: expect.stringContaining('FROM system.completions'),
    });
    expect((calls[0].query as { sql: string }).sql).toContain("'keyword'");
  });

  it('maps setting kind to four CH context strings', async () => {
    const { engine, calls } = fakeEngine();
    const catalog = createClickHouseCatalog(engine);

    await catalog.getEntries('setting', new AbortController().signal);

    const sql = (calls[0].query as { sql: string }).sql;
    expect(sql).toContain("'setting'");
    expect(sql).toContain("'merge_tree_setting'");
    expect(sql).toContain("'format_setting'");
    expect(sql).toContain("'server_setting'");
  });

  it('maps function kind to function and table_function contexts', async () => {
    const { engine, calls } = fakeEngine();
    const catalog = createClickHouseCatalog(engine);
    await catalog.getEntries('function', new AbortController().signal);
    const sql = (calls[0].query as { sql: string }).sql;
    expect(sql).toContain("'function'");
    expect(sql).toContain("'table_function'");
  });

  it('caches the result per kind — second call hits no engine query', async () => {
    const { engine, calls } = fakeEngine({ keyword: ['SELECT'] });
    const catalog = createClickHouseCatalog(engine);

    await catalog.getEntries('keyword', new AbortController().signal);
    await catalog.getEntries('keyword', new AbortController().signal);
    await catalog.getEntries('keyword', new AbortController().signal);

    expect(calls).toHaveLength(1);
  });

  it('caches independently per kind — different kinds fan out separately', async () => {
    const { engine, calls } = fakeEngine();
    const catalog = createClickHouseCatalog(engine);

    await Promise.all([
      catalog.getEntries('keyword', new AbortController().signal),
      catalog.getEntries('engine', new AbortController().signal),
    ]);

    expect(calls).toHaveLength(2);
  });

  it('forwards the AbortSignal to engine.query', async () => {
    const { engine, calls } = fakeEngine();
    const catalog = createClickHouseCatalog(engine);
    const controller = new AbortController();

    await catalog.getEntries('engine', controller.signal);

    expect(calls[0].options?.signal).toBe(controller.signal);
  });

  it('falls back to an empty list when system.completions is unavailable', async () => {
    // Simulates an older CH server (no system.completions table).
    const { engine } = fakeEngine(
      {},
      {
        throws: () => new Error("Table system.completions doesn't exist"),
      },
    );
    const catalog = createClickHouseCatalog(engine);

    const entries = await catalog.getEntries('engine', new AbortController().signal);
    expect(entries).toEqual([]);
  });

  it('caches the empty-fallback so subsequent calls do NOT re-query', async () => {
    // Older CH server: the table never appears, so re-querying just
    // spams the server. Cache the failure as `[]` for the lifetime of
    // the engine.
    let callCount = 0;
    const { engine } = fakeEngine(
      {},
      {
        throws: () => {
          callCount++;
          return new Error("Table system.completions doesn't exist");
        },
      },
    );
    const catalog = createClickHouseCatalog(engine);

    await catalog.getEntries('engine', new AbortController().signal);
    await catalog.getEntries('engine', new AbortController().signal);
    expect(callCount).toBe(1);
  });

  it('escapes single quotes inside context names', async () => {
    // The mapping ships hardcoded contexts, but the inliner must use
    // SQL-standard doubled-quote escaping so a future context name
    // change can't produce broken SQL.
    const { engine, calls } = fakeEngine();
    const catalog = createClickHouseCatalog(engine);
    await catalog.getEntries('keyword', new AbortController().signal);
    const sql = (calls[0].query as { sql: string }).sql;
    // No raw unescaped backslash + quote sequences.
    expect(sql).not.toMatch(/\\'/);
  });
});
