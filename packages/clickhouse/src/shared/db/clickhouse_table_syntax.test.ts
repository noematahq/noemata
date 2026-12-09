import { expect, it } from 'vitest';
import { clickhouseSQLDriver } from './clickhouse_sql_driver.ts';

const { columnCodec, indexType } = clickhouseSQLDriver.resources;

it('accepts a codec list and refuses text after it', () => {
  expect({
    list: columnCodec('Delta(8), ZSTD(1)'),
    bare: columnCodec('ZSTD'),
    wrapped: columnCodec('CODEC(ZSTD(1)) DEFAULT 1'),
    clause: columnCodec('ZSTD(1)) ENGINE = Memory'),
  }).toEqual({
    list: { ok: true },
    bare: { ok: true },
    wrapped: { ok: false, reason: 'unexpected trailing input at offset 15' },
    clause: { ok: false, reason: 'unexpected trailing input at offset 7' },
  });
});

it('accepts one index type and refuses a list or a granularity clause', () => {
  expect({
    bare: indexType('minmax'),
    arguments: indexType('tokenbf_v1(32768, 3, 0)'),
    list: indexType('minmax, set(100)'),
    clause: indexType('minmax GRANULARITY 4'),
  }).toEqual({
    bare: { ok: true },
    arguments: { ok: true },
    list: { ok: false, reason: 'expected one index type, found 2' },
    clause: { ok: false, reason: 'unexpected trailing input at offset 7' },
  });
});
