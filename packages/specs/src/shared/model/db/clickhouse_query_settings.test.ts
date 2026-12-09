import { expect, it } from 'vitest';
import {
  checkClickHouseQueryConfig,
  resolveClickHouseReadOnlyLevel,
} from './clickhouse_query_settings.ts';
import {
  ClusterReadOnlyLevelError,
  InvalidReadOnlyLevelError,
  ReservedQuerySettingError,
} from './clickhouse_query_settings_errors.ts';

it('resolves an unset level to 1 and keeps 1 and 2', () => {
  expect([undefined, 1, 2].map(resolveClickHouseReadOnlyLevel)).toEqual([1, 1, 2]);
});

it.each([0, 3, '2', null])('rejects the level %j', (level) => {
  expect(() => resolveClickHouseReadOnlyLevel(level)).toThrow(InvalidReadOnlyLevelError);
});

it.each([
  ['readonly', 'db.clickhouse.readonly'],
  ['enable_http_compression', 'db.clickhouse.compression'],
])('rejects `%s` in the query settings', (setting, field) => {
  expect(() => checkClickHouseQueryConfig({ query_settings: { [setting]: 1 } })).toThrow(
    new ReservedQuerySettingError('db.clickhouse.query_settings', setting, field),
  );
});

it('returns the resolved level of a valid config', () => {
  expect(
    checkClickHouseQueryConfig({ readonly: 2, cluster: false, query_settings: { max_threads: 2 } }),
  ).toBe(2);
});

it.each([undefined, 'default', 'replicas'])('rejects level 2 with the cluster %j', (cluster) => {
  expect(() => checkClickHouseQueryConfig({ readonly: 2, cluster })).toThrow(
    ClusterReadOnlyLevelError,
  );
});

it('accepts level 1 with a cluster', () => {
  expect(checkClickHouseQueryConfig({ readonly: 1, cluster: 'default' })).toBe(1);
});
