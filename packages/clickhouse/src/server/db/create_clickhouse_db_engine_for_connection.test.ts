import { afterEach, expect, it, vi } from 'vitest';
import { createClient } from '@clickhouse/client';
import type { DBConnectionConfig } from '@noemata/app-config/config/db/db_config.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { ClickHouseChannel } from '../client/channel.ts';
import { NO_RESOURCE_LEDGER } from '../../shared/db/resources/resource_ledger_store.ts';
import { createClickHouseDBEngineForConnection } from './create_clickhouse_db_engine_for_connection.ts';

// Reload the channel so its client factory is mocked even when files share a worker.
vi.hoisted(() => vi.resetModules());

vi.mock(import('@clickhouse/client'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, createClient: vi.fn(original.createClient) };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it.each<{
  config: Omit<DBConnectionConfig['clickhouse'], 'hosts'>;
  overrides: Record<string, string | number>;
  expected: Record<string, string | number>;
  timeoutMs: number;
}>([
  {
    config: {},
    overrides: {},
    expected: {
      max_execution_time: 60,
      readonly: 1,
      session_timezone: 'UTC',
      cancel_http_readonly_queries_on_client_close: 1,
      join_default_strictness: 'ALL',
      aggregate_functions_null_for_empty: 0,
      enable_global_with_statement: 1,
      cast_keep_nullable: 0,
      join_use_nulls: 0,
      prefer_column_name_to_alias: 0,
      count_distinct_implementation: 'uniqExact',
      enable_materialized_cte: 1,
    },
    timeoutMs: 60_000,
  },
  {
    config: {
      request_timeout: 12,
      query_settings: {
        max_threads: 2,
        join_use_nulls: 1,
        cast_keep_nullable: 1,
        enable_global_with_statement: 0,
        session_timezone: 'Europe/Amsterdam',
      },
    },
    overrides: {},
    expected: {
      max_execution_time: 12,
      readonly: 1,
      session_timezone: 'Europe/Amsterdam',
      cancel_http_readonly_queries_on_client_close: 1,
      max_threads: 2,
      join_default_strictness: 'ALL',
      aggregate_functions_null_for_empty: 0,
      enable_global_with_statement: 0,
      cast_keep_nullable: 1,
      join_use_nulls: 1,
      prefer_column_name_to_alias: 0,
      count_distinct_implementation: 'uniqExact',
      enable_materialized_cte: 1,
    },
    timeoutMs: 12_000,
  },
  {
    config: {
      request_timeout: 12,
      query_settings: {
        max_execution_time: 9,
        max_threads: 2,
        join_use_nulls: 1,
        cast_keep_nullable: 1,
        enable_global_with_statement: 0,
        session_timezone: 'Europe/Amsterdam',
      },
    },
    overrides: {
      max_threads: 4,
      cast_keep_nullable: 0,
      enable_global_with_statement: 1,
      session_timezone: 'UTC',
    },
    expected: {
      max_execution_time: 9,
      readonly: 1,
      session_timezone: 'UTC',
      cancel_http_readonly_queries_on_client_close: 1,
      max_threads: 4,
      join_default_strictness: 'ALL',
      aggregate_functions_null_for_empty: 0,
      enable_global_with_statement: 1,
      cast_keep_nullable: 0,
      join_use_nulls: 1,
      prefer_column_name_to_alias: 0,
      count_distinct_implementation: 'uniqExact',
      enable_materialized_cte: 1,
    },
    timeoutMs: 12_000,
  },
])(
  'preserves configured settings and applies explicit overrides: %j',
  async ({ config, overrides, expected, timeoutMs }) => {
    const hosts = 'http://127.0.0.1:8123';
    const auth = { username: 'default', password: '' };
    const channel = new ClickHouseChannel({
      hosts,
      request_timeout: timeoutMs / 1000,
      coordination: 'none',
    });
    const connection = channel.as({ auth, database: 'default' });
    const query = vi.spyOn(connection.dispatch, 'query').mockResolvedValue([]);
    const open = vi.spyOn(ClickHouseChannel, 'open').mockResolvedValue(channel);
    vi.spyOn(channel, 'as').mockReturnValue(connection);
    const controller = new AbortController();
    const runtime = await createClickHouseDBEngineForConnection({
      clickhouse: { hosts, ...config },
      deployment: 'noemata',
      auth,
      logger: new ServerLoggerProvider().get(),
      querySettings: overrides,
      ledger: () => NO_RESOURCE_LEDGER,
    });
    try {
      await runtime.engine.query('SELECT 1', { kind: 'panel', signal: controller.signal });
      expect(open).toHaveBeenCalledWith(
        {
          hosts,
          request_timeout: timeoutMs / 1000,
          coordination: 'none',
        },
        null,
      );
      expect(
        vi.mocked(createClient).mock.calls.map(([options]) => options?.request_timeout),
      ).toEqual([timeoutMs]);
      expect(query.mock.calls[0]?.[0].clickhouse_settings).toEqual(expected);
      const dialect = runtime.engine.queryDialect;
      const extension = dialect.inMemoryTypeRules.joinNullExtension(
        { value: { integer: { bits: 32, signed: true } }, nullable: false },
        dialect.inMemoryRuleSettings,
      );
      expect(extension?.value).toBe(expected.join_use_nulls === 1 ? null : 0);
    } finally {
      controller.abort();
      await runtime.close();
    }
  },
);

it("names the command's settings when they contain `readonly`", async () => {
  await expect(
    createClickHouseDBEngineForConnection({
      clickhouse: { hosts: 'http://127.0.0.1:8123' },
      deployment: 'noemata',
      auth: { username: 'default', password: '' },
      logger: new ServerLoggerProvider().get(),
      querySettings: { readonly: 0 },
      ledger: () => NO_RESOURCE_LEDGER,
    }),
  ).rejects.toThrow("The command's query settings sets `readonly`");
});
