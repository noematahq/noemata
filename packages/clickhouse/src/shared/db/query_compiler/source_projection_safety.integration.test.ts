import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { scalarBinding, tableBinding } from '@noemata/frames/shared/testing/view_fixtures.ts';
import { compileView } from '@noemata/frames/shared/testing/compile_view.ts';
import { q } from '@noemata/sql/query_node.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import type { QueryObject } from '@noemata/sql/query_fragment.ts';
import { createTestClient } from '../../testing/test_client.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';
import { buildView } from '../../testing/clickhouse_view_fixtures.ts';

const virtualTable = `source_virtual_${crypto.randomUUID().replaceAll('-', '')}`;
let client: ClickHouseClientLike;
beforeAll(async () => {
  client = createTestClient();
  await client.command({
    query: `CREATE TABLE ${virtualTable} (Time UInt8, Value UInt8) ENGINE = MergeTree ORDER BY Time`,
  });
  await client.insert({
    table: virtualTable,
    format: 'JSONEachRow',
    values: [{ Time: 1, Value: 2 }],
  });
});
afterAll(async () => {
  await client.command({ query: `DROP TABLE IF EXISTS ${virtualTable}` });
  await client.close();
});

const rows = "values('Time UInt8, Value UInt8, Foo UInt8', (1,5,10), (1,7,20))";

function compile(
  sql: string | QueryNode,
  source: string | undefined,
  scalars: Record<string, string> = {},
  bindings: Record<string, string> = {},
  fusion = false,
): QueryObject {
  return compileView(
    typeof sql === 'string' ? clickhouseDialect.parseOrThrow(q.uncached, sql) : sql,
    buildView({
      tables: {
        samples: tableBinding({
          table: 'raw_samples',
          where: 'Time > 0',
          scalars,
          ...(source === undefined
            ? {}
            : { relation: { query: `SELECT ${source} FROM raw_samples` } }),
        }),
      },
      bindings: Object.fromEntries(
        Object.entries(bindings).map(([name, body]) => [name, scalarBinding(body)]),
      ),
    }),
    { fusion },
  );
}

async function execute(query: QueryObject, input = rows) {
  const result = await client.query({
    query: `${query.sql.replaceAll('FROM raw_samples', `FROM ${input}`)} SETTINGS output_format_json_quote_64bit_integers = 0`,
    query_params: query.parameters,
    format: 'JSONEachRow',
  });
  return result.json<Record<string, unknown>>();
}

describe.each([false, true])('source projection safety with fusion=%s', (fusion) => {
  it.each([undefined, 'Time, Value, Foo', "Time, COLUMNS('^(Value|Foo)$')"])(
    'preserves source ownership when binding names overlap: %s',
    async (source) => {
      const queries = [
        compile('SELECT Foo, Value FROM samples ORDER BY Value', source, {}, { Foo: '99' }, fusion),
        compile(
          'SELECT Foo, Value FROM samples ORDER BY Value',
          source,
          {},
          { Foo: 'sum(Value)' },
          fusion,
        ),
        compile(
          'SELECT Foo FROM samples ORDER BY Value',
          source,
          { Foo: 'sum(Value)' },
          {},
          fusion,
        ),
        compile(
          'SELECT Bar FROM samples ORDER BY Value',
          source,
          { Bar: 'Foo + Value' },
          { Foo: '99' },
          fusion,
        ),
        compile('SELECT Value FROM samples WHERE Foo > 15', source, {}, { Foo: '99' }, fusion),
      ];
      expect(await Promise.all(queries.map((query) => execute(query)))).toEqual([
        [
          { Foo: 10, Value: 5 },
          { Foo: 20, Value: 7 },
        ],
        [
          { Foo: 10, Value: 5 },
          { Foo: 20, Value: 7 },
        ],
        [{ Foo: 10 }, { Foo: 20 }],
        [{ Bar: 15 }, { Bar: 27 }],
        [{ Value: 7 }],
      ]);
    },
  );

  it.each(['Time, Value', "Time, COLUMNS('^Value$')"])(
    'narrows when the source proves a binding name excluded: %s',
    async (source) => {
      const query = compile(
        'SELECT Bar FROM samples ORDER BY Value',
        source,
        { Bar: 'Foo + Value' },
        { Foo: '99' },
        fusion,
      );
      expect({
        narrowed: !query.sql.includes('samples AS (SELECT *'),
        rows: await execute(query),
      }).toEqual({
        narrowed: true,
        rows: [{ Bar: 104 }, { Bar: 106 }],
      });
    },
  );

  it.each(['count(*)', 'count(DISTINCT *)', 'countDistinct(*)', 'uniqExact(*)', 'uniq(*)'])(
    'preserves complete wildcard dependencies for %s',
    async (expression) => {
      const parsed = compile(`SELECT ${expression} AS n FROM samples`, undefined, {}, {}, fusion);
      const raw = compile(
        q.uncached.select({
          items: [
            q.uncached.aliasedSelectItem(
              q.uncached.selectItem(q.uncached.syntax.expression(expression)),
              q.uncached.unqualifiedIdentifier('n'),
            ),
          ],
          from: q.uncached.ident('samples'),
        }),
        undefined,
        {},
        {},
        fusion,
      );
      expect(await Promise.all([execute(parsed), execute(raw)])).toEqual([[{ n: 2 }], [{ n: 2 }]]);
    },
  );

  it('preserves structured aggregate wildcard dependencies', async () => {
    const query = compile(
      q.uncached.select({
        items: [
          q.uncached.aliasedSelectItem(
            q.uncached.selectItem(q.uncached.aggregate('uniqExact', { star: {} })),
            q.uncached.unqualifiedIdentifier('n'),
          ),
        ],
        from: q.uncached.ident('samples'),
      }),
      undefined,
      {},
      {},
      fusion,
    );
    expect(await execute(query)).toEqual([{ n: 2 }]);
  });

  it.each([
    ["x'56616C7565'", '56616C7565'],
    ["b'01010110'", '01010110'],
  ])('retains unresolved encoded selector literals: %s', async (pattern, excluded) => {
    const input = `values('Time UInt8, Value UInt8, \`${excluded}\` UInt8', (1,5,42), (2,7,43))`;
    const source = `Time, COLUMNS(${pattern})`;
    const included = compile('SELECT Value FROM samples ORDER BY Time', source, {}, {}, fusion);
    expect({
      retained: included.sql.includes(`COLUMNS(${pattern})`),
      rows: await execute(included, input),
    }).toEqual({
      retained: true,
      rows: [{ Value: 5 }, { Value: 7 }],
    });
    await expect(
      execute(compile(`SELECT \`${excluded}\` FROM samples`, source, {}, {}, fusion), input),
    ).rejects.toThrow();
  });

  it.each(['Time, T', "Time, COLUMNS('^T$')"])(
    'preserves a parent column that can supply a dotted binding reference: %s',
    async (source) => {
      const query = compile('SELECT `T.x` FROM samples', source, {}, { 'T.x': '99' }, fusion);
      const input = "values('Time UInt8, T Tuple(x UInt8,y UInt8)', (1,(2,3)))";
      expect(await execute(query, input)).toEqual([{ 'T.x': 2 }]);
    },
  );

  it('does not expose a tuple subcolumn that the selector never enumerated', async () => {
    const query = compile('SELECT `T.x` FROM samples', "Time, COLUMNS('^T[.]x$')", {}, {}, fusion);
    const input = "values('Time UInt8, T Tuple(x UInt8,y UInt8)', (1,(2,3)))";
    await expect(execute(query, input)).rejects.toThrow();
    const explicit = compile('SELECT `T.x` FROM samples', 'Time, `T.x`', {}, {}, fusion);
    expect(await execute(explicit, input)).toEqual([{ 'T.x': 2 }]);
  });

  it('does not expose a virtual column through a regex match', async () => {
    const query = compile('SELECT _part FROM samples', "Time, COLUMNS('^_part$')", {}, {}, fusion);
    await expect(execute(query, virtualTable)).rejects.toThrow();
    const explicit = compile('SELECT _part FROM samples', 'Time, _part', {}, {}, fusion);
    const result = await execute(explicit, virtualTable);
    expect(result).toEqual([{ _part: expect.any(String) }]);
  });

  it('preserves literal column names containing regex metacharacters', async () => {
    const input = "values('Time UInt8, `T.x` UInt8, `a+b` UInt8, `a|b` UInt8', (1,2,3,4))";
    const query = compile(
      'SELECT `T.x`, `a+b`, `a|b` FROM samples',
      "Time, COLUMNS('T[.]x|a[+]b|a[|]b')",
      {},
      {},
      fusion,
    );
    expect(await execute(query, input)).toEqual([{ 'T.x': 2, 'a+b': 3, 'a|b': 4 }]);
  });
});
