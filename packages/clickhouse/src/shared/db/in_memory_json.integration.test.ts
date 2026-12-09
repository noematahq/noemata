import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { columnFromArray, int32, utf8, Table as ArrowTable } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { executeInMemoryPlan } from '@noemata/frames/shared/db/execute_in_memory_plan.ts';
import { inMemorySchemas } from '@noemata/frames/shared/db/in_memory_schema.ts';
import { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import { createTestClient, createTestConnection } from '../testing/test_client.ts';
import { isChDBEngine } from '../testing/test_engine.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { dataTableToClickHouseExternal } from './clickhouse_external_table.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';

/** A JSON `\uXXXX` escape, spelled so this file holds no escape of its own. */
const escape = (hex: string) => `\\${'u'}${hex}`;
const character = (...codes: number[]) => String.fromCharCode(...codes);

// Integers at the 64-bit bounds, doubles whose text differs from the source
// (`2.0`, `1e3`, `-0.0`), and the exponent thresholds at 1e21 and 1e-7.
const numbers = [
  ...['0', '-0', '1', '-1', '2', '42', '2.0', '200.0', '1e3', '1.50', '-0.0', '0.5', '4.35'],
  ...['1E-7', '0.1e1', '1e21', '1e22', '1e20', '123456789.125', '0.1', '1e-5', '0.00001'],
  ...['1.0E+2', '5e-324', '1.7976931348623157e308', '3.141592653589793238'],
  ...['0.30000000000000004', '1e15', '1e16', '1e17', '123456789012345680000.0', '1e-6', '1e-7'],
  ...['0.000001', '0.000001234', '1.5e-10', '123456789012345.67', '12345678901234567890.5'],
  ...['9007199254740993', '9223372036854775807', '9223372036854775808', '18446744073709551615'],
  ...['-9223372036854775808', '1e19', '-1e19', '1e300', '9223372036854775807.0'],
  ...['0e0', '-0e0', '1e-400', '-1e-400', '1E308', '0.0', '-0.0e5'],
];

const controlCharacters = Array.from({ length: 32 }, (_, code) => character(code)).join('');

const strings = [
  `"${escape('ud83d')}${escape('ude00')} ${escape('uD83D')}${escape('uDE00')} ${escape('00e9')} ${escape('007f')} ${escape('2028')}${escape('2029')} ${escape('0085')}${escape('00a0')}${escape('feff')}"`,
  '"a\\/b/c \\"q\\" \\\\ <>&\'"',
  JSON.stringify(controlCharacters),
  JSON.stringify(
    `${character(0xe9)} ${character(0xd83d, 0xde00)} ${character(0x7f)} ${character(0x2028)} ${character(0xa0)}`,
  ),
  `"${escape('0000')}"`,
  '""',
  '"17"',
];

// Strings that `JSONExtractInt` reads as integers or decimal numbers, and
// strings it does not read as either. NaN spellings are omitted because
// ClickHouse's result depends on the CPU and the executor raises an error.
const numericStrings = [
  ...['17', '1.5', '17abc', ' 17', '17 ', '1e3', '0x10', '+5', '-3', '', '-', '1.9e0', '.5', '5.'],
  ...['9223372036854775807', '9223372036854775808', '-9223372036854775808', '1e30', 'inf'],
  ...['-9223372036854775809', '-9223372036854775808.5', '9223372036854775807.5', '1e18', '1e19'],
  ...['true', '0017', '1_000', 'str', '1e', '+.5', '-1.5e2', '+1.5e2', '1.e2', '+', '.', 'e5'],
  ...['1e+2', '1e-1', '15e-1', '-0', '00', '1.0', 'Infinity', '-inf', '0x1p3', '-.5e1', '1E3'],
  ...['1 e2', '0.999e1', '123456789012345678901234567890e-20', 'nanx', '1.5.2', '--1', '1,5'],
].map((text) => JSON.stringify(text));

// Doubles at the edges of the `Int64` range, and fractions that truncate toward zero.
const doubles = [
  ...['9.3e18', '9223372036854774784.0', '-9223372036854775808.0', '-9223372036854777856.0'],
  ...['0.9999', '-0.9999', '2.5', '-2.5', '1.0', '0.0'],
];

const invalid = [
  ...['', ' ', 'not json', '{"a":1} trailing', '{"a":1,}', '[1,2', 'NaN', "{'a':1}", '[1,,2]'],
  ...['[,1]', '{"a"}', '{a:1}', 'tru', 'TRUE', 'Null', '+1', '.5', '5.', '1.e3', '1e', '-', '0x1'],
  ...['1 2', '{}{}', '-01', '00', '01', '1e400', '[1e400]', '1.8e308', '"open', '[1]]', '{"a":}'],
  ...['{,}', '[1 2]', '{"a":1,"a"}', '"\\x41"', '"\\a"'],
  ...[`"${escape('ud83d')}"`, `"${escape('ude00')}"`, `"${escape('ud83d')}x"`, `"${escape('00')}"`],
  ...[`"${character(9)}"`, `"${character(31)}"`, `${character(11)}1`, `${character(12)}1`],
  ...[`${character(0xa0)}1`, `1${character(0)}`],
];

const valid = [
  ...['null', 'true', 'false', `${character(0xfeff)}1`, '\n\r\t 1\n\r\t ', '{}', '[]', '[[]]'],
  ...['[{}]', '  42 ', '{ "x" : [ 1 , 2.0 ] , "o" : { "k" : null , "t" : true } }'],
  '{"b":1,"a":{"d":1,"c":2}}',
  '[1,"x",null,true,{"b":1},[2],1.50]',
];

// JSON value depth counts each enclosing array or object, plus the value itself, up to 1024.
const deep = [
  `${'['.repeat(1024)}${']'.repeat(1024)}`,
  `${'['.repeat(1025)}${']'.repeat(1025)}`,
  `${'['.repeat(1023)}1${']'.repeat(1023)}`,
  `${'['.repeat(1024)}1${']'.repeat(1024)}`,
  `${'['.repeat(1024)}"s"${']'.repeat(1024)}`,
  `${'{"a":'.repeat(1023)}1${'}'.repeat(1023)}`,
  `${'{"a":'.repeat(1024)}1${'}'.repeat(1024)}`,
];

// Integers outside the 64-bit range. ClickHouse reads one as a string from
// 26.8 on; the chDB engine predates that and rejects the document.
const wideIntegers = [
  ...['18446744073709551616', '-9223372036854775809', '100000000000000000000'],
  '[1,100000000000000000000]',
];

const objects = [
  '{"a":1,"b":2,"c":3}',
  '{"a":{"b":{"c":"deep"}}}',
  '{"a":{"b":[1,2]},"c":null}',
  '{"a":[{"b":"first"},{"b":"second"}]}',
  '{"k":1,"k":2,"k":"three"}',
  `{"":"emptykey","a.b":"dot","k\\"q":"esc","${escape('00e9')}":"accent"}`,
  '{"a":null}',
  '{"a":"x"}',
  '{"a":""}',
  '{"a":true,"b":7,"c":3}',
  '{"a":["s",1,1.50,null,true,[1, 2],{"k":null},"",-0.0,1e3]}',
  '{"a":[]}',
  '{"a":{"b":["x","y"]}}',
  '{"a":1,"b":"8","c":2.9}',
  '[["p","q"]]',
  '{}',
  '"a"',
  'not json',
];

/** `d` holds each document; `w` holds it as the `k` member of an object; `n` is `d` with NULL cells. */
function documentTable(documents: readonly string[]): Table {
  const table = Table.fromArrays(
    {
      id: documents.map((_, index) => index + 1),
      d: [...documents],
      w: documents.map((document) => `{"k":${document}}`),
      n: documents.map((document, index) => (index % 3 === 0 ? null : document)),
    },
    { types: { id: int32(), d: utf8(), w: utf8(), n: utf8() } },
  );
  const arrow = table.toArrow();
  return Table.fromArrow(
    new ArrowTable(
      {
        ...arrow.schema,
        fields: arrow.schema.fields.map((field) => ({ ...field, nullable: field.name === 'n' })),
      },
      arrow.children,
    ),
  );
}

const shallow = [...numbers, ...doubles, ...strings, ...numericStrings, ...invalid, ...valid];
const values = documentTable([...shallow, ...deep]);
/** Documents in `values` with no nesting deeper than 1000 levels. */
const shallowValues = documentTable(shallow);
const paths = documentTable(objects);
const wide = documentTable(wideIntegers);

/** One row shaped like an HTTP effect response: a `json` codec column over JSON text. */
const response = Table.fromColumns([
  ['id', Column.fromArray([1, 2], int32())],
  [
    'body',
    new Column(columnFromArray(['{"id":"a1","usage":{"total":7}}', null], utf8()), {
      codec: 'json',
    }),
  ],
]);

const read = (source: string, keys: string) =>
  `JSONExtractRaw(${source}${keys}) AS raw, JSONExtractString(${source}${keys}) AS text, JSONHas(${source}${keys}) AS has, JSONLength(${source}${keys}) AS length`;

const list = (source: string, keys: string) =>
  `JSONExtractArrayRaw(${source}${keys}) AS raw_items, JSONExtract(${source}${keys}, 'Array(String)') AS items`;

const convert = (source: string, keys: string) =>
  `JSONExtractInt(${source}${keys}) AS integer, JSONExtractBool(${source}${keys}) AS boolean`;

describe('JSON functions match ClickHouse', () => {
  let client: ClickHouseClientLike;
  /**
   * Whether the server returns `''` as the raw text of a value nested more than
   * 1000 levels deep, as ClickHouse 26.9 does. The in-memory planner returns the
   * text, as ClickHouse 26.8 does.
   */
  let limitsRawTextDepth: boolean;
  const controller = new AbortController();
  beforeAll(async () => {
    client = createTestClient();
    const result = await client.query({
      query: "SELECT JSONExtractRaw(repeat('[', 1001) || repeat(']', 1001)) = '' AS limited",
      format: 'JSONEachRow',
    });
    const [row] = await result.json<{ limited: number }>();
    limitsRawTextDepth = row?.limited === 1;
  });
  afterAll(async () => {
    controller.abort();
    await client.close();
  });

  async function compare(sql: string, data: Table, values: Record<string, unknown> = {}) {
    const tables = new Map([['ext', data]]);
    const { plan, parameters } = planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, sql),
      inMemorySchemas(tables),
      values,
      clickhouseDialect,
    );
    if (!isInMemoryPlan(plan)) {
      throw new Error(plan.remote.reason);
    }
    const local = executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null });
    const remote = await executeWithExternalTables(
      { query: sql, signal: controller.signal, query_params: values },
      [dataTableToClickHouseExternal('ext', data)],
      createTestConnection(),
      { text: sql, executed: sql },
      { work: { kind: 'panel' } },
    );
    expect(local.toRecords()).toEqual(remote.toRecords());
    expect(local.toArrow().schema.fields.map(({ type, nullable }) => ({ type, nullable }))).toEqual(
      remote.toArrow().schema.fields.map(({ type, nullable }) => ({ type, nullable })),
    );
  }

  it.each([
    `SELECT id, ${read('d', '')} FROM ext ORDER BY id`,
    `SELECT id, ${read('w', ", 'k'")} FROM ext ORDER BY id`,
    `SELECT id, ${read('n', '')} FROM ext ORDER BY id`,
    `SELECT id, ${convert('d', '')} FROM ext ORDER BY id`,
    `SELECT id, ${convert('w', ", 'k'")} FROM ext ORDER BY id`,
    `SELECT id, ${convert('n', '')} FROM ext ORDER BY id`,
    `SELECT id, ${list('d', '')} FROM ext ORDER BY id`,
    `SELECT id, ${list('w', ", 'k'")} FROM ext ORDER BY id`,
  ])('for every kind of value: %s', async (sql) => {
    await compare(sql, limitsRawTextDepth ? shallowValues : values);
  });

  it.each(
    [
      "'a'",
      "'a', 'b'",
      "'a', 'b', 'c'",
      "'k'",
      "''",
      "'a.b'",
      "'k\"q'",
      "'é'",
      "'missing'",
    ].flatMap((keys) => [
      `SELECT id, ${read('d', `, ${keys}`)} FROM ext ORDER BY id`,
      `SELECT id, ${read('n', `, ${keys}`)} FROM ext ORDER BY id`,
      `SELECT id, ${convert('n', `, ${keys}`)} FROM ext ORDER BY id`,
      `SELECT id, ${list('d', `, ${keys}`)} FROM ext ORDER BY id`,
    ]),
  )('along a key path: %s', async (sql) => {
    await compare(sql, paths);
  });

  it.each([
    [', {key:String}', { key: 'a' }],
    [', {key:String}', { key: 'missing' }],
    [", 'a', {key:String}", { key: 'b' }],
    [', {first:String}, {second:String}', { first: 'a', second: 'b' }],
  ])('along a key path read from parameters: %s with %o', async (keys, values) => {
    await compare(`SELECT id, ${read('d', keys)} FROM ext ORDER BY id`, paths, values);
    await compare(`SELECT id, ${list('d', keys)} FROM ext ORDER BY id`, paths, values);
  });

  it.each([
    "SELECT id FROM ext WHERE JSONExtractString(d, 'a') != '' ORDER BY id",
    "SELECT id FROM ext WHERE JSONHas(n, 'a') ORDER BY id",
    "SELECT id, if(JSONHas(d, 'a', 'b'), 'nested', 'flat') AS shape FROM ext ORDER BY id",
    "SELECT id, concat(JSONExtractString(d, 'a'), '/', JSONExtractRaw(d, 'a')) AS both FROM ext ORDER BY id",
    "SELECT id, JSONExtractString(JSONExtractRaw(d, 'a'), 'b', 'c') AS nested FROM ext ORDER BY id",
    "SELECT id, JSONLength(d, 'a') + 1 AS next FROM ext ORDER BY id",
    "SELECT id, JSONExtractInt(d, 'a') + JSONExtractInt(d, 'b') AS total FROM ext ORDER BY id",
    "SELECT id, if(JSONExtractBool(d, 'a'), 'on', 'off') AS state FROM ext ORDER BY id",
    "SELECT id FROM ext WHERE JSONExtractInt(d, 'c') > 2 ORDER BY id",
    "SELECT id, arrayConcat(JSONExtract(d, 'a', 'Array(String)'), array('end')) AS items FROM ext ORDER BY id",
    "SELECT id, arraySlice(JSONExtractArrayRaw(d, 'a'), 2) AS tail FROM ext ORDER BY id",
    "SELECT id, JSONExtract(coalesce(n, '[]'), 'a', 'Array(String)') AS items FROM ext ORDER BY id",
    "SELECT id, JSONExtractBool(d, 'a') AND JSONHas(d, 'b') AS both FROM ext ORDER BY id",
    "SELECT id, JSONExtractBool(d, 'a') = JSONHas(d, 'b') AS same FROM ext ORDER BY id",
    "SELECT id, coalesce(JSONExtractBool(n, 'a'), JSONHas(d, 'b')) AS first FROM ext ORDER BY id",
    "SELECT JSONExtractBool(d, 'a') AS flag, count(*) AS rows FROM ext GROUP BY flag ORDER BY flag",
  ])('inside a larger expression: %s', async (sql) => {
    await compare(sql, paths);
  });

  it('over a column with the json codec', async () => {
    await compare(
      "SELECT id, JSONExtractString(body, 'id') AS item, JSONExtractRaw(body, 'usage', 'total') AS total FROM ext ORDER BY id",
      response,
    );
  });

  describe.skipIf(isChDBEngine())('on the pinned server', () => {
    it.each([
      `SELECT id, ${read('d', '')} FROM ext ORDER BY id`,
      `SELECT id, ${read('w', ", 'k'")} FROM ext ORDER BY id`,
      `SELECT id, ${convert('d', '')} FROM ext ORDER BY id`,
      `SELECT id, ${list('d', '')} FROM ext ORDER BY id`,
    ])('for integers outside the 64-bit range: %s', async (sql) => {
      await compare(sql, wide);
    });
  });
});
