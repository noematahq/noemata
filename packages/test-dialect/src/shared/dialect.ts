import { ClickHouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { CLICKHOUSE_PINNED_SETTINGS } from '@noemata/clickhouse-sql/pinned_settings.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';

/** ClickHouse dialect used by shared-package tests and test doubles. */
export const testDialect: QueryDialect = new ClickHouseDialect(CLICKHOUSE_PINNED_SETTINGS);
