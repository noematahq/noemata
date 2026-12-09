import { expect, it } from 'vitest';
import { clickhouseColumnType } from './clickhouse_column_type.ts';
import { clickhouseSQLDriver } from './clickhouse_sql_driver.ts';

it('accepts a data type and refuses text that is not one type', () => {
  expect({
    map: clickhouseColumnType('Map(LowCardinality(String), String)'),
    unclosed: clickhouseColumnType('Map(String'),
    codec: clickhouseSQLDriver.resources.columnType('String CODEC(ZSTD(1))'),
  }).toEqual({
    map: { ok: true },
    unclosed: { ok: false, reason: 'expected ) at offset 10' },
    codec: { ok: false, reason: 'unexpected trailing input at offset 7' },
  });
});
