import { describe, expect, it, vi } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import type { DBQuery } from '@noemata/frames/shared/db/db_driver.ts';
import { createTableColumnProbe } from '@noemata/frames/shared/db/table_column_probe.ts';
import { clickhouseSQLDriver } from './clickhouse_sql_driver.ts';

function harness() {
  const requests: { sql: string; parameters: Record<string, unknown>; signal: AbortSignal }[] = [];
  const read = vi.fn(async () => [
    'hostname',
    'event_time',
    'ProfileEvent_Read',
    'CurrentMetric_Memory',
    'ignored',
  ]);
  const query = (async <TRow>(
    fragment: Parameters<DBQuery>[0],
    options: Parameters<DBQuery>[1],
  ) => {
    if (typeof fragment === 'string') {
      throw new Error('Expected a structured query');
    }
    const parameters = fragment.parameters ?? {};
    requests.push({ sql: fragment.sql, parameters, signal: options.signal });
    const names = await read();
    const rows = fragment.sql.includes('FROM system.columns')
      ? Object.entries(parameters)
          .filter(([key]) => key.startsWith('table_'))
          .flatMap(([key, table]) =>
            names.map((name) => ({
              table,
              name,
              current: 'default',
              database: parameters[key.replace('table_', 'database_')] ?? 'default',
            })),
          )
      : names.map((name) => ({ name }));
    return rows as TRow[];
  }) as DBQuery;
  const probe = createTableColumnProbe(clickhouseSQLDriver, query);
  return { probe, requests, read };
}

const source = (table: string) => ({ table, relation: undefined });

describe('batched table columns', () => {
  it('batches only requested misses, shares aliases and retains completed table schemas', async () => {
    const { probe, requests } = harness();
    const caller = new AbortController();
    try {
      await Promise.all(
        ['system.metric_log', 'otel_logs', 'system.metric_log'].map((table) =>
          probe.columns(source(table), caller.signal),
        ),
      );
      await probe.columns(source('otel_logs'), caller.signal);
      await probe.columns(source('system.parts'), caller.signal);
      expect(requests.map(({ parameters }) => parameters)).toEqual([
        { database_0: 'system', table_0: 'metric_log', table_1: 'otel_logs' },
        { database_0: 'system', table_0: 'parts' },
      ]);
      expect(requests.every(({ sql }) => sql.includes('FROM system.columns'))).toBe(true);
    } finally {
      caller.abort();
    }
  });

  it('derives a wide selector projection from the shared physical schema', async () => {
    const { probe, requests } = harness();
    const caller = new AbortController();
    try {
      const relation = clickhouseSQLDriver.queryDialect.parseOrRaw(
        q.uncached,
        "SELECT hostname, event_time, COLUMNS('^(ProfileEvent_|CurrentMetric_)') FROM system.metric_log",
      );
      if (!(relation.kind === 'select')) {
        throw new Error('Expected a SELECT');
      }
      const columns = await probe.columns({ table: 'system.metric_log', relation }, caller.signal);
      expect([...columns]).toEqual([
        'hostname',
        'event_time',
        'ProfileEvent_Read',
        'CurrentMetric_Memory',
      ]);
      expect(requests).toHaveLength(1);
      expect(requests[0].sql).toContain('FROM system.columns');
    } finally {
      caller.abort();
    }
  });

  it('describes computed expressions and missing explicit columns instead of guessing their schema', async () => {
    const { probe, requests } = harness();
    const caller = new AbortController();
    try {
      for (const sql of [
        'SELECT upper(hostname) AS host FROM system.metric_log',
        'SELECT missing FROM system.metric_log',
      ]) {
        const relation = clickhouseSQLDriver.queryDialect.parseOrRaw(q.uncached, sql);
        if (!(relation.kind === 'select')) {
          throw new Error('Expected a SELECT');
        }
        await probe.columns({ table: 'system.metric_log', relation }, caller.signal);
      }
      expect(requests.map(({ sql }) => sql.startsWith('DESCRIBE'))).toEqual([true, false, true]);
    } finally {
      caller.abort();
    }
  });

  it('keeps a batch alive for other tables and aborts it when its last caller leaves', async () => {
    const { probe, requests, read } = harness();
    const pending = Promise.withResolvers<string[]>();
    read.mockImplementation(() => pending.promise);
    const first = new AbortController();
    const second = new AbortController();
    const a = probe.columns(source('a'), first.signal);
    const b = probe.columns(source('b'), second.signal);
    const rejected = Promise.allSettled([a, b]);
    await Promise.resolve();
    expect(requests).toHaveLength(1);
    first.abort();
    expect(requests[0].signal.aborted).toBe(false);
    second.abort();
    expect(requests[0].signal.aborted).toBe(true);
    expect((await rejected).map(({ status }) => status)).toEqual(['rejected', 'rejected']);
    pending.resolve(['name']);
    const retry = new AbortController();
    try {
      await expect(probe.columns(source('a'), retry.signal)).resolves.toEqual(new Set(['name']));
      expect(requests).toHaveLength(2);
    } finally {
      retry.abort();
    }
  });
});
