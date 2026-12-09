import type { InMemoryClickHouseSettings } from './engine/clickhouse_engine_settings.ts';

/** ClickHouse settings shared by the server driver and in-memory planner. */
export const CLICKHOUSE_PINNED_SETTINGS = {
  session_timezone: 'UTC',
  join_default_strictness: 'ALL',
  join_use_nulls: 0,
  aggregate_functions_null_for_empty: 0,
  cast_keep_nullable: 0,
  enable_global_with_statement: 1,
  prefer_column_name_to_alias: 0,
  count_distinct_implementation: 'uniqExact',
} as const satisfies InMemoryClickHouseSettings;
