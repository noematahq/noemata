import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { DBDriver } from '@noemata/frames/shared/db/db_driver.ts';
import type { DBResourceDriver } from '@noemata/frames/shared/db/resources/resource_driver.ts';
import { clickhouseColumnType } from './clickhouse_column_type.ts';
import { clickhouseColumnCodec, clickhouseIndexType } from './clickhouse_table_syntax.ts';
import { clickhouseLookups } from './clickhouse_lookups.ts';
import {
  clickhouseResourceSupport,
  clickhouseInstalledColumn,
  columnKey,
  projectionItem,
} from './clickhouse_resource_plan.ts';
import { clickhouseReadsColumn } from './clickhouse_reads_column.ts';
import { bindStatement } from './format.ts';
import { ClickHouseRollupInlinePlanner } from './rollup/rollup_inline_plan.ts';
import { clickhouseInstalledRollups, clickhouseRollupOffer } from './rollup/rollup_offer_plan.ts';
import { ClickHouseRollupRawRows } from './rollup/rollup_raw_rows.ts';
import { clickhouseViewDialect } from './query_compiler/lower_measures.ts';

/**
 * Settings for every query a headless render runs to measure or analyze it.
 *
 * `use_query_condition_cache` defaults to on and remembers which granules a
 * predicate already rejected, so a second run of the same command reads a
 * fraction of the rows and hides the pruning failures a scanned-row count is
 * there to show. Cold numbers are also the production-representative ones:
 * the compiler inlines the timerange at millisecond precision, so a real
 * page view is never a cache hit either. The result cache defaults to off;
 * setting it guards against a deployment that turned it on. From ClickHouse
 * 26.8 the condition cache also covers `ORDER BY … LIMIT n` reads, gated by
 * `use_query_condition_cache_for_top_k`, which has no effect while
 * `use_query_condition_cache` is 0 (measured on 26.8.1: zero hits and zero
 * misses).
 */
const MEASUREMENT_SETTINGS = { use_query_cache: 0, use_query_condition_cache: 0 } as const;

/** ClickHouse SQL services used by {@link DBDriver}. */
type ClickHouseSQLDriver = Pick<
  DBDriver,
  'queryDialect' | 'viewDialect' | 'bind' | 'lookups' | 'measurementSettings'
> & {
  resources: Pick<
    DBResourceDriver,
    | 'supports'
    | 'projectionItem'
    | 'columnType'
    | 'columnCodec'
    | 'indexType'
    | 'columnKey'
    | 'readsColumn'
    | 'rollupOffer'
    | 'rollupRawRows'
    | 'rollupInlinePlanner'
    | 'installedRollups'
    | 'installedColumn'
  >;
};

/**
 * ClickHouse SQL services that do not require a database connection.
 */
export const clickhouseSQLDriver: ClickHouseSQLDriver = {
  queryDialect: clickhouseDialect,
  measurementSettings: MEASUREMENT_SETTINGS,
  bind: bindStatement,
  viewDialect: clickhouseViewDialect,
  lookups: clickhouseLookups,
  // Resource support checks require no database connection.
  resources: {
    supports: clickhouseResourceSupport,
    projectionItem,
    columnType: clickhouseColumnType,
    columnCodec: clickhouseColumnCodec,
    indexType: clickhouseIndexType,
    columnKey,
    readsColumn: clickhouseReadsColumn,
    rollupOffer: clickhouseRollupOffer,
    rollupRawRows(source, definition, grain) {
      return new ClickHouseRollupRawRows(source, definition, grain);
    },
    rollupInlinePlanner(relation) {
      return new ClickHouseRollupInlinePlanner(relation);
    },
    installedRollups: clickhouseInstalledRollups,
    installedColumn: clickhouseInstalledColumn,
  },
};
