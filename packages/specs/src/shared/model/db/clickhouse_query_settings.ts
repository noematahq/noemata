import { forbiddenPropertyNames, ts } from '@noemata/tinyschema';
import { DEFAULT_CLICKHOUSE_CLUSTER } from './clickhouse_cluster.ts';
import {
  ClusterReadOnlyLevelError,
  InvalidReadOnlyLevelError,
  ReservedQuerySettingError,
} from './clickhouse_query_settings_errors.ts';

/**
 * ClickHouse settings sent with every data query, such as
 * `{ max_threads: 2 }`. Per-query settings override these settings by key.
 * The {@link RESERVED_CLICKHOUSE_SETTINGS} are rejected.
 */
export type ClickHouseQuerySettingsConfig = Record<string, string | number | boolean>;

/**
 * The `readonly` level of data queries. Both levels reject writes, DDL, and a
 * change of `readonly` itself.
 * - `1` also rejects temporary tables, table functions such as `url()` and
 *   `remote()`, and settings changes inside the SQL, such as a `SETTINGS`
 *   clause.
 * - `2` allows temporary tables, table functions, and settings changes inside
 *   the SQL. The database account's grants then decide whether a statement can
 *   call `url()` or `remote()`. Level `2` requires `db.clickhouse.cluster:
 *   false`.
 */
export type ClickHouseReadOnlyLevel = 1 | 2;

/** The `readonly` level of data queries when `db.clickhouse.readonly` is unset. */
export const DEFAULT_CLICKHOUSE_READONLY: ClickHouseReadOnlyLevel = 1;

export const clickHouseReadOnlyLevelSchema = ts.exact<ClickHouseReadOnlyLevel>()(
  ts.def(
    'ClickHouseReadOnlyLevel',
    ts.raw<ClickHouseReadOnlyLevel>({ type: 'number', enum: [1, 2] }),
  ),
);

/**
 * ClickHouse settings that a settings map may not contain, each mapped to the
 * `db.clickhouse` field that sets it.
 */
const RESERVED_CLICKHOUSE_SETTINGS = {
  readonly: 'db.clickhouse.readonly',
  enable_http_compression: 'db.clickhouse.compression',
} as const;

/** The schema description of a settings map's forbidden property names. */
const RESERVED_CLICKHOUSE_SETTINGS_DESCRIPTION =
  'Set the read-only level with `db.clickhouse.readonly` and result compression with `db.clickhouse.compression`.';

export const clickHouseQuerySettingsConfigSchema = ts.exact<ClickHouseQuerySettingsConfig>()(
  ts.def(
    'ClickHouseQuerySettingsConfig',
    ts.object(
      {},
      {
        additionalProperties: ts.oneOf([ts.string(), ts.number(), ts.boolean()]),
        propertyNames: forbiddenPropertyNames(
          Object.keys(RESERVED_CLICKHOUSE_SETTINGS),
          RESERVED_CLICKHOUSE_SETTINGS_DESCRIPTION,
        ),
      },
    ),
  ),
);

/**
 * Throws {@link ReservedQuerySettingError} when `settings` contains one of the
 * {@link RESERVED_CLICKHOUSE_SETTINGS}. `source` names the settings map in the
 * error message, e.g. `db.clickhouse.query_settings`.
 */
export function assertNoReservedSetting(
  settings: Readonly<Record<string, unknown>> | null,
  source: string,
): void {
  if (!settings) {
    return;
  }
  for (const [setting, field] of Object.entries(RESERVED_CLICKHOUSE_SETTINGS)) {
    if (Object.hasOwn(settings, setting)) {
      throw new ReservedQuerySettingError(source, setting, field);
    }
  }
}

/**
 * Returns the configured `db.clickhouse.readonly` level, or
 * {@link DEFAULT_CLICKHOUSE_READONLY} when it is unset. Throws
 * {@link InvalidReadOnlyLevelError} for any other value, such as `0`.
 */
export function resolveClickHouseReadOnlyLevel(level: unknown): ClickHouseReadOnlyLevel {
  if (level === undefined) {
    return DEFAULT_CLICKHOUSE_READONLY;
  }
  if (level === 1 || level === 2) {
    return level;
  }
  throw new InvalidReadOnlyLevelError(level);
}

/**
 * Checks the read-only level, the cluster, and the query settings of a
 * ClickHouse connection config, which the server loads without schema
 * validation, and returns the resolved level. Throws
 * {@link ClusterReadOnlyLevelError} for level `2` unless `cluster` is `false`.
 */
export function checkClickHouseQueryConfig(clickhouse: {
  readonly?: unknown;
  cluster?: unknown;
  query_settings?: Readonly<Record<string, unknown>>;
}): ClickHouseReadOnlyLevel {
  assertNoReservedSetting(clickhouse.query_settings ?? null, 'db.clickhouse.query_settings');
  const level = resolveClickHouseReadOnlyLevel(clickhouse.readonly);
  if (level === 2 && clickhouse.cluster !== false) {
    throw new ClusterReadOnlyLevelError(
      typeof clickhouse.cluster === 'string' ? clickhouse.cluster : DEFAULT_CLICKHOUSE_CLUSTER,
    );
  }
  return level;
}
