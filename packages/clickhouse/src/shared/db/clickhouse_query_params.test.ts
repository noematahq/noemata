import { expect, it } from 'vitest';
import { clickhouseQueryParams } from './clickhouse_query_params.ts';

it('serializes negative zero according to the placeholder type', () => {
  const parameters = { a: 0, b: 'x', c: [1, 2] };
  const sql =
    'SELECT {z:Float64}, {u:UInt32}, {l:Array(Float64)}, {n:Array(Nullable(Float64))}, {i:Array(Float64)}, {t:Array(String)}, {w:Nullable(Int64)}';
  expect({
    unchanged: clickhouseQueryParams(parameters, 'SELECT {a:Float64}') === parameters,
    converted: clickhouseQueryParams(
      {
        z: -0,
        u: -0,
        l: [1, -0],
        n: [-0, null],
        i: [-0, Infinity, -Infinity, Number.NaN],
        t: ['a', -0],
        w: -0,
      },
      sql,
    ),
  }).toEqual({
    unchanged: true,
    converted: {
      z: '-0',
      u: 0,
      l: '[1,-0]',
      n: '[-0,NULL]',
      i: '[-0,inf,-inf,nan]',
      t: ['a', 0],
      w: 0,
    },
  });
});
