import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import type { Query } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { tableBinding } from '@noemata/frames/shared/testing/view_fixtures.ts';
import { compileInContext } from '@noemata/frames/shared/testing/compile_view.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';
import { createTestClient } from '../../testing/test_client.ts';
import { buildView } from '../../testing/clickhouse_view_fixtures.ts';

/** A raw statement as the compiler receives it: parsed at the boundary. */
function parsed(query: Query): QueryNode {
  const fragment = toFragmentObject(query);
  return clickhouseDialect.parseOrThrow(q.uncached, fragment.sql, fragment.parameters);
}

/**
 * The property the whole feature rests on, which a text assertion cannot prove:
 * a real engine resolves a top-level `WITH` literal *inside a nested subquery*,
 * so a view `where` can bound a scoping subquery over another relation.
 */
describe('window-bound bindings (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let logsTable = '';

  beforeAll(async () => {
    client = createTestClient({ sessionId: 'window-bounds' });
    logsTable = `otel_logs_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    await client.command({
      // UTC-pinned: `fromUnixTimestamp64Milli` yields UTC, so an unpinned column
      // would compare against the server's local zone instead.
      query: `CREATE TABLE ${logsTable} (Timestamp DateTime64(3, 'UTC'), Scope String, SessionId String, UserEmail String) ENGINE = MergeTree ORDER BY Timestamp`,
    });
    await client.insert({
      table: logsTable,
      values: [
        // `keep`'s defining event is inside the window; `stale`'s predates it by
        // more than the widening, so its in-window transcript row stays unscoped.
        {
          Timestamp: '1970-01-01 00:00:03.000',
          Scope: 'events',
          SessionId: 'keep',
          UserEmail: 'a@x',
        },
        {
          Timestamp: '1970-01-01 00:00:04.000',
          Scope: 'transcript',
          SessionId: 'keep',
          UserEmail: '',
        },
        {
          Timestamp: '1970-01-01 00:00:00.100',
          Scope: 'events',
          SessionId: 'stale',
          UserEmail: 'a@x',
        },
        {
          Timestamp: '1970-01-01 00:00:03.000',
          Scope: 'transcript',
          SessionId: 'stale',
          UserEmail: '',
        },
        // Another user, entirely inside the window — must never be attributed.
        {
          Timestamp: '1970-01-01 00:00:04.000',
          Scope: 'events',
          SessionId: 'other',
          UserEmail: 'b@x',
        },
        {
          Timestamp: '1970-01-01 00:00:04.500',
          Scope: 'transcript',
          SessionId: 'other',
          UserEmail: '',
        },
      ],
      format: 'JSONEachRow',
    });
  });

  afterAll(async () => {
    await client.command({ query: `DROP TABLE IF EXISTS ${logsTable}` });
    await client.close();
  });

  it('resolves the bound inside a nested scoping subquery', async () => {
    // Transcript rows carry no user, so they are attributed by session id
    // through a subquery over the raw table, bounded to the window widened by
    // 500ms — the shape `@claude_code/views/logs` uses when scoped to a user.
    const view = buildView({
      tables: {
        logs: tableBinding({
          table: logsTable,
          timestamp: 'Timestamp',
          where:
            `(Scope = 'events' AND UserEmail = 'a@x') OR (Scope = 'transcript' AND SessionId IN (` +
            `SELECT DISTINCT SessionId FROM ${logsTable} WHERE Scope = 'events' AND UserEmail = 'a@x' ` +
            `AND Timestamp >= fromUnixTimestamp64Milli(_time_start - 500) ` +
            `AND Timestamp < fromUnixTimestamp64Milli(_time_end)))`,
        }),
      },
    });
    const compiled = compileInContext(
      parsed('SELECT DISTINCT SessionId FROM logs ORDER BY SessionId'),
      view,
      { timerange: { start: 2_000, end: 6_000 } },
      clickhouseDialect,
    );

    const result = await client.query({
      query: compiled.sql,
      query_params: compiled.parameters,
      format: 'JSONEachRow',
    });
    const rows = await result.json<{ SessionId: string }>();

    // Only `keep`: its transcript row is attributed through the subquery.
    // `stale` is dropped because the bound reached it and excluded it — the
    // proof the literal resolved at that depth rather than being ignored.
    expect(rows.map((row) => row.SessionId)).toEqual(['keep']);
  });
});
